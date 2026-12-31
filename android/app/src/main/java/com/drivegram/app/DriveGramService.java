package com.drivegram.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class DriveGramService extends Service {
    private static final String TAG = "DriveGramService";
    public static final String CHANNEL_ID = "drivegram_media_channel";
    public static final int NOTIFICATION_ID = 4040;

    public static final String ACTION_UPDATE_MEDIA = "com.drivegram.app.ACTION_UPDATE_MEDIA";
    public static final String ACTION_STOP_MEDIA = "com.drivegram.app.ACTION_STOP_MEDIA";
    public static final String ACTION_CLEAR_MEDIA = "com.drivegram.app.ACTION_CLEAR_MEDIA";
    public static final String ACTION_PLAY_PAUSE = "com.drivegram.app.ACTION_PLAY_PAUSE";
    public static final String ACTION_REWIND = "com.drivegram.app.ACTION_REWIND";
    public static final String ACTION_FAST_FORWARD = "com.drivegram.app.ACTION_FAST_FORWARD";
    public static final String ACTION_NEXT = "com.drivegram.app.ACTION_NEXT";
    public static final String ACTION_PREVIOUS = "com.drivegram.app.ACTION_PREVIOUS";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_SUBTITLE = "subtitle";
    public static final String EXTRA_ARTWORK_URL = "artwork_url";
    public static final String EXTRA_IS_PLAYING = "is_playing";
    public static final String EXTRA_POSITION_MS = "position_ms";
    public static final String EXTRA_DURATION_MS = "duration_ms";
    public static final String EXTRA_HAS_NEXT = "has_next";
    public static final String EXTRA_HAS_PREV = "has_prev";

    private static final long WAKELOCK_TIMEOUT_MS = 4L * 60L * 60L * 1000L; // 4h safety cap
    private static final int MAX_ARTWORK_BYTES = 2 * 1024 * 1024;
    private static final int MAX_ARTWORK_PX = 256;
    private static final int MAX_ARTWORK_REDIRECTS = 3;
    private static final Set<String> ALLOWED_ARTWORK_HOSTS = new HashSet<>(Arrays.asList(
        "i.ytimg.com",
        "img.youtube.com",
        "yt3.ggpht.com",
        "m.media-amazon.com",
        "ia.media-imdb.com",
        "books.google.com",
        "image.tmdb.org",
        "images.unsplash.com",
        "is1-ssl.mzstatic.com",
        "is2-ssl.mzstatic.com",
        "is3-ssl.mzstatic.com",
        "is4-ssl.mzstatic.com",
        "is5-ssl.mzstatic.com"
    ));

    private static volatile boolean isRunning = false;

    public static boolean isServiceRunning() {
        return isRunning;
    }

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    private MediaSession mediaSession;
    private NotificationManager notificationManager;
    private ExecutorService artworkExecutor;
    private Handler mainHandler;

    private String currentTitle = "DriveGram";
    private String currentSubtitle = "Reprodução ativa";
    private volatile String currentArtworkUrl = "";
    private Bitmap currentArtworkBitmap = null;
    private boolean currentIsPlaying = false;
    private long currentPositionMs = 0L;
    private long currentDurationMs = 0L;
    private boolean currentHasNext = false;
    private boolean currentHasPrev = false;
    private volatile boolean isForeground = false;

    @Override
    public void onCreate() {
        super.onCreate();
        Log.d(TAG, "DriveGramService created");
        isRunning = true;

        notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        artworkExecutor = Executors.newSingleThreadExecutor();
        mainHandler = new Handler(Looper.getMainLooper());

        createNotificationChannel();
        initLocks();
        initMediaSession();
    }

    private void initLocks() {
        try {
            PowerManager powerManager = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (powerManager != null) {
                wakeLock = powerManager.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "DriveGram::MediaWakeLock"
                );
                wakeLock.setReferenceCounted(false);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Could not create WakeLock: " + t.getMessage());
        }

        try {
            WifiManager wifiManager = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wifiManager != null) {
                int wifiMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                    : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                wifiLock = wifiManager.createWifiLock(wifiMode, "DriveGram::MediaWifiLock");
                wifiLock.setReferenceCounted(false);
            }
        } catch (Throwable t) {
            Log.w(TAG, "Could not create WifiLock: " + t.getMessage());
        }
    }

    private void acquirePlaybackLocks() {
        try {
            if (wakeLock != null) {
                wakeLock.acquire(WAKELOCK_TIMEOUT_MS);
            }
        } catch (Throwable t) {
            Log.w(TAG, "WakeLock acquire notice: " + t.getMessage());
        }
        try {
            if (wifiLock != null && !wifiLock.isHeld()) {
                wifiLock.acquire();
            }
        } catch (Throwable t) {
            Log.w(TAG, "WifiLock acquire notice: " + t.getMessage());
        }
        // NOTE: AudioFocus is intentionally NOT requested here.
        // Chromium WebView already manages Android AudioFocus via AudioFocusDelegate;
        // requesting it separately causes AUDIOFOCUS_LOSS ping-pong that immediately pauses playback.
    }

    private void releasePlaybackLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {}
        try {
            if (wifiLock != null && wifiLock.isHeld()) {
                wifiLock.release();
            }
        } catch (Throwable ignored) {}
    }

    private void initMediaSession() {
        try {
            mediaSession = new MediaSession(this, "DriveGramMediaSession");
            mediaSession.setCallback(new MediaSession.Callback() {
                @Override
                public void onPlay() {
                    MainActivity.dispatchMediaAction("play", -1);
                }

                @Override
                public void onPause() {
                    MainActivity.dispatchMediaAction("pause", -1);
                }

                @Override
                public void onStop() {
                    MainActivity.dispatchMediaAction("stop", -1);
                    stopMediaAndService();
                }

                @Override
                public void onRewind() {
                    MainActivity.dispatchMediaAction("rewind", -1);
                }

                @Override
                public void onFastForward() {
                    MainActivity.dispatchMediaAction("forward", -1);
                }

                @Override
                public void onSkipToNext() {
                    MainActivity.dispatchMediaAction("next", -1);
                }

                @Override
                public void onSkipToPrevious() {
                    MainActivity.dispatchMediaAction("previous", -1);
                }

                @Override
                public void onSeekTo(long pos) {
                    MainActivity.dispatchMediaAction("seek", Math.max(0L, pos));
                }
            });
            mediaSession.setActive(true);
        } catch (Throwable t) {
            Log.e(TAG, "Failed to initialize MediaSession: " + t.getMessage(), t);
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && notificationManager != null) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "Reprodução DriveGram",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Controles de mídia e reprodução em segundo plano do DriveGram");
            channel.setShowBadge(false);
            channel.setSound(null, null);
            channel.enableVibration(false);
            notificationManager.createNotificationChannel(channel);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (action == null) {
            return START_NOT_STICKY;
        }

        switch (action) {
            case ACTION_UPDATE_MEDIA: {
                String title = intent.getStringExtra(EXTRA_TITLE);
                String subtitle = intent.getStringExtra(EXTRA_SUBTITLE);
                String artworkUrl = intent.getStringExtra(EXTRA_ARTWORK_URL);
                currentTitle = (title != null && !title.trim().isEmpty()) ? title.trim() : "DriveGram";
                currentSubtitle = (subtitle != null && !subtitle.trim().isEmpty()) ? subtitle.trim() : "Reproduzindo mídia";
                currentIsPlaying = intent.getBooleanExtra(EXTRA_IS_PLAYING, false);
                currentPositionMs = Math.max(0L, intent.getLongExtra(EXTRA_POSITION_MS, 0L));
                currentDurationMs = Math.max(0L, intent.getLongExtra(EXTRA_DURATION_MS, 0L));
                currentHasNext = intent.getBooleanExtra(EXTRA_HAS_NEXT, false);
                currentHasPrev = intent.getBooleanExtra(EXTRA_HAS_PREV, false);

                if (currentIsPlaying) {
                    acquirePlaybackLocks();
                } else {
                    releasePlaybackLocks();
                }

                updateMediaSessionState();
                showOrUpdateNotification();

                String normalizedArt = (artworkUrl != null) ? artworkUrl.trim() : "";
                if (!normalizedArt.equals(currentArtworkUrl)) {
                    currentArtworkUrl = normalizedArt;
                    currentArtworkBitmap = null;
                    if (!normalizedArt.isEmpty()) {
                        loadArtworkAsync(normalizedArt);
                    }
                }
                break;
            }
            case ACTION_PLAY_PAUSE:
                MainActivity.dispatchMediaAction("toggle", -1);
                break;
            case ACTION_REWIND:
                MainActivity.dispatchMediaAction("rewind", -1);
                break;
            case ACTION_FAST_FORWARD:
                MainActivity.dispatchMediaAction("forward", -1);
                break;
            case ACTION_NEXT:
                MainActivity.dispatchMediaAction("next", -1);
                break;
            case ACTION_PREVIOUS:
                MainActivity.dispatchMediaAction("previous", -1);
                break;
            case ACTION_STOP_MEDIA:
                MainActivity.dispatchMediaAction("stop", -1);
                stopMediaAndService();
                break;
            case ACTION_CLEAR_MEDIA:
                stopMediaAndService();
                break;
            default:
                break;
        }

        return START_NOT_STICKY;
    }

    private void updateMediaSessionState() {
        if (mediaSession == null) return;
        try {
            mediaSession.setActive(true);

            long actions = PlaybackState.ACTION_PLAY
                | PlaybackState.ACTION_PAUSE
                | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_STOP
                | PlaybackState.ACTION_REWIND
                | PlaybackState.ACTION_FAST_FORWARD;
            if (currentDurationMs > 0) {
                actions |= PlaybackState.ACTION_SEEK_TO;
            }
            if (currentHasNext) {
                actions |= PlaybackState.ACTION_SKIP_TO_NEXT;
            }
            if (currentHasPrev) {
                actions |= PlaybackState.ACTION_SKIP_TO_PREVIOUS;
            }

            int state = currentIsPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
            float speed = currentIsPlaying ? 1.0f : 0.0f;

            PlaybackState.Builder stateBuilder = new PlaybackState.Builder()
                .setActions(actions)
                .setState(state, currentPositionMs, speed);
            mediaSession.setPlaybackState(stateBuilder.build());

            MediaMetadata.Builder metaBuilder = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, currentSubtitle)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, "DriveGram");
            if (currentDurationMs > 0) {
                metaBuilder.putLong(MediaMetadata.METADATA_KEY_DURATION, currentDurationMs);
            }
            if (currentArtworkBitmap != null) {
                metaBuilder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, currentArtworkBitmap);
                metaBuilder.putBitmap(MediaMetadata.METADATA_KEY_ART, currentArtworkBitmap);
            }
            mediaSession.setMetadata(metaBuilder.build());
        } catch (Throwable t) {
            Log.w(TAG, "updateMediaSessionState notice: " + t.getMessage());
        }
    }

    private PendingIntent servicePendingIntent(String action, int requestCode) {
        Intent intent = new Intent(this, DriveGramService.class);
        intent.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getService(this, requestCode, intent, flags);
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int contentFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            contentFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, openIntent, contentFlags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);

        int smallIcon = currentIsPlaying
            ? android.R.drawable.ic_media_play
            : android.R.drawable.ic_media_pause;

        builder.setContentTitle(currentTitle)
            .setContentText(currentSubtitle)
            .setSmallIcon(smallIcon)
            .setContentIntent(contentIntent)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(currentIsPlaying)
            .setShowWhen(false)
            .setOnlyAlertOnce(true)
            .setDeleteIntent(servicePendingIntent(ACTION_STOP_MEDIA, 99));

        if (currentArtworkBitmap != null) {
            builder.setLargeIcon(currentArtworkBitmap);
        }

        // Action 0: Rewind (-15s)
        builder.addAction(new Notification.Action.Builder(
            android.R.drawable.ic_media_rew,
            "-15s",
            servicePendingIntent(ACTION_REWIND, 1)
        ).build());

        // Action 1: Play / Pause
        builder.addAction(new Notification.Action.Builder(
            currentIsPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
            currentIsPlaying ? "Pausar" : "Reproduzir",
            servicePendingIntent(ACTION_PLAY_PAUSE, 2)
        ).build());

        // Action 2: Fast Forward (+30s)
        builder.addAction(new Notification.Action.Builder(
            android.R.drawable.ic_media_ff,
            "+30s",
            servicePendingIntent(ACTION_FAST_FORWARD, 3)
        ).build());

        // Action 3: Stop / Close
        builder.addAction(new Notification.Action.Builder(
            android.R.drawable.ic_menu_close_clear_cancel,
            "Fechar",
            servicePendingIntent(ACTION_STOP_MEDIA, 4)
        ).build());

        Notification.MediaStyle mediaStyle = new Notification.MediaStyle()
            .setShowActionsInCompactView(0, 1, 2);
        if (mediaSession != null) {
            mediaStyle.setMediaSession(mediaSession.getSessionToken());
        }
        builder.setStyle(mediaStyle);

        return builder.build();
    }

    private void showOrUpdateNotification() {
        Notification notification = buildNotification();
        try {
            if (!isForeground) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                } else {
                    startForeground(NOTIFICATION_ID, notification);
                }
                isForeground = true;
            } else if (notificationManager != null) {
                notificationManager.notify(NOTIFICATION_ID, notification);
            }
        } catch (Throwable t) {
            Log.e(TAG, "Error showing media notification: " + t.getMessage(), t);
            try {
                if (!isForeground) {
                    startForeground(NOTIFICATION_ID, notification);
                    isForeground = true;
                }
            } catch (Throwable ignored) {}
        }
    }

    private boolean isAllowedArtworkUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            URL parsed = new URL(rawUrl.trim());
            String protocol = parsed.getProtocol() != null ? parsed.getProtocol().toLowerCase(Locale.ROOT) : "";
            String host = parsed.getHost() != null ? parsed.getHost().toLowerCase(Locale.ROOT) : "";
            int port = parsed.getPort();
            if ("http".equals(protocol)) {
                return ("127.0.0.1".equals(host) || "localhost".equals(host)) && port == 5000;
            }
            if ("https".equals(protocol)) {
                return ALLOWED_ARTWORK_HOSTS.contains(host) || host.endsWith(".googleusercontent.com");
            }
            return false;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private void loadArtworkAsync(final String artworkUrl) {
        if (artworkExecutor == null || !isAllowedArtworkUrl(artworkUrl)) return;
        artworkExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                String currentUrlStr = artworkUrl;
                int responseCode = -1;
                for (int hop = 0; hop <= MAX_ARTWORK_REDIRECTS; hop++) {
                    if (!isAllowedArtworkUrl(currentUrlStr)) return;
                    URL url = new URL(currentUrlStr);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setConnectTimeout(3000);
                    conn.setReadTimeout(3000);
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestMethod("GET");
                    responseCode = conn.getResponseCode();
                    if (responseCode == HttpURLConnection.HTTP_MOVED_PERM
                        || responseCode == HttpURLConnection.HTTP_MOVED_TEMP
                        || responseCode == HttpURLConnection.HTTP_SEE_OTHER
                        || responseCode == 307
                        || responseCode == 308) {
                        String location = conn.getHeaderField("Location");
                        conn.disconnect();
                        conn = null;
                        if (location == null || location.trim().isEmpty()) return;
                        currentUrlStr = new URL(url, location.trim()).toString();
                        continue;
                    }
                    break;
                }
                if (conn == null || responseCode < 200 || responseCode >= 300) {
                    return;
                }
                byte[] bytes;
                try (InputStream in = conn.getInputStream();
                     ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[8192];
                    int read;
                    int total = 0;
                    while ((read = in.read(buf)) != -1) {
                        total += read;
                        if (total > MAX_ARTWORK_BYTES) return;
                        out.write(buf, 0, read);
                    }
                    bytes = out.toByteArray();
                }

                BitmapFactory.Options boundsOpts = new BitmapFactory.Options();
                boundsOpts.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(bytes, 0, bytes.length, boundsOpts);

                int sampleSize = 1;
                while (boundsOpts.outWidth / sampleSize > MAX_ARTWORK_PX * 2
                    || boundsOpts.outHeight / sampleSize > MAX_ARTWORK_PX * 2) {
                    sampleSize *= 2;
                }

                BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
                decodeOpts.inSampleSize = sampleSize;
                final Bitmap decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, decodeOpts);
                if (decoded == null) return;

                final Handler handler = mainHandler;
                if (handler != null) {
                    handler.post(() -> {
                        if (isRunning && artworkUrl.equals(currentArtworkUrl) && isForeground) {
                            currentArtworkBitmap = decoded;
                            updateMediaSessionState();
                            if (notificationManager != null) {
                                notificationManager.notify(NOTIFICATION_ID, buildNotification());
                            }
                        }
                    });
                }
            } catch (Throwable t) {
                Log.d(TAG, "Artwork fetch notice: " + t.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private void stopMediaAndService() {
        currentIsPlaying = false;
        isForeground = false;
        isRunning = false;
        currentArtworkUrl = "";
        currentArtworkBitmap = null;
        releasePlaybackLocks();
        if (mediaSession != null) {
            try {
                mediaSession.setActive(false);
            } catch (Throwable ignored) {}
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Throwable ignored) {}
        stopSelf();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopMediaAndService();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        Log.d(TAG, "DriveGramService destroyed");
        isRunning = false;
        isForeground = false;
        releasePlaybackLocks();
        if (mainHandler != null) {
            mainHandler.removeCallbacksAndMessages(null);
            mainHandler = null;
        }
        if (mediaSession != null) {
            try {
                mediaSession.setActive(false);
                mediaSession.release();
            } catch (Throwable ignored) {}
            mediaSession = null;
        }
        if (artworkExecutor != null) {
            artworkExecutor.shutdownNow();
            artworkExecutor = null;
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
