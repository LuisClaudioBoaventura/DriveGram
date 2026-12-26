import React from 'react';
import { Palette, Check, Sparkles } from 'lucide-react';
import { useTheme } from '../utils/theme.js';
import { useTranslation } from '../i18n/index.js';

interface ThemesSectionProps {
  onFeedback: (fb: { type: 'success' | 'error'; message: string }) => void;
}

export const ThemesSection: React.FC<ThemesSectionProps> = ({ onFeedback }) => {
  const { currentTheme, themeId, setTheme, themesList } = useTheme();
  const { t } = useTranslation();

  return (
    <div className="p-3.5 sm:p-5 rounded-2xl bg-gradient-to-br from-purple-50/50 via-indigo-50/30 to-blue-50/40 dark:from-drive-darkBg dark:to-drive-darkBg border border-purple-100 dark:border-drive-darkBorder space-y-4 animate-in fade-in duration-150">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-2 font-bold text-xs sm:text-sm text-purple-800 dark:text-purple-300">
          <Palette className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />
          <span>{t('syncModal.themesTitle', 'Temas & Aparência')}</span>
        </div>
        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-purple-100 dark:bg-purple-950/80 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-800 flex items-center gap-1.5 shadow-xs">
          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: currentTheme.colors.primary }} />
          <span>{currentTheme.name} ({currentTheme.tag})</span>
        </span>
      </div>

      <p className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed">
        {t('syncModal.themesSubtitle', 'Personalize as cores, contraste e estilo visual do DriveGram')}
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {themesList.map((th) => {
          const isSelected = themeId === th.id;
          return (
            <button
              key={th.id}
              type="button"
              onClick={() => {
                if (themeId === th.id) return;
                setTheme(th.id);
                onFeedback({
                  type: 'success',
                  message: `${t('syncModal.themeSwitchSuccess', 'Tema alterado com sucesso!')} (${th.name})`
                });
              }}
              className={`p-3.5 rounded-2xl border text-left transition-all flex flex-col justify-between relative group cursor-pointer ${
                isSelected
                  ? 'bg-purple-600 text-white border-purple-600 shadow-md shadow-purple-500/25 ring-2 ring-purple-400/40'
                  : 'bg-white dark:bg-drive-darkSurface border-gray-200 dark:border-drive-darkBorder text-gray-700 dark:text-gray-300 hover:border-purple-400 dark:hover:border-purple-500/60 hover:shadow-xs'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="flex -space-x-1 shrink-0 p-1 rounded-lg bg-black/10 dark:bg-black/30 border border-black/10 dark:border-white/10">
                      {th.previewSwatches.map((color, idx) => (
                        <span
                          key={idx}
                          className="w-3.5 h-3.5 rounded-full ring-1 ring-white/30 dark:ring-black/40 shadow-xs"
                          style={{ backgroundColor: color }}
                        />
                      ))}
                    </div>
                    <div className="min-w-0">
                      <span className="font-bold text-xs sm:text-sm block truncate">
                        {th.name}
                      </span>
                      <span className={`text-[10px] block truncate font-medium ${isSelected ? 'text-purple-100' : 'text-gray-400'}`}>
                        {th.tag}
                      </span>
                    </div>
                  </div>
                  {isSelected ? (
                    <div className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center shrink-0">
                      <Check className="w-3.5 h-3.5 text-white" />
                    </div>
                  ) : (
                    <div className="w-4 h-4 rounded-full border border-gray-300 dark:border-gray-600 group-hover:border-purple-500 shrink-0" />
                  )}
                </div>

                <div
                  className="w-full h-11 rounded-xl p-1.5 flex items-center justify-between gap-1.5 border my-2 text-[10px] select-none"
                  style={{
                    backgroundColor: th.colors.bg,
                    borderColor: th.colors.border,
                    color: th.isDark ? '#e2e8f0' : '#1e293b'
                  }}
                >
                  <div
                    className="h-full px-2 rounded-lg flex items-center gap-1.5 font-bold shrink-0 shadow-xs"
                    style={{ backgroundColor: th.colors.surface, borderColor: th.colors.border }}
                  >
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: th.colors.primary }} />
                    <span>Preview</span>
                  </div>
                  <div className="flex-1 flex justify-end gap-1">
                    <span
                      className="px-2 py-0.5 rounded-md text-[9px] font-semibold text-white shadow-xs"
                      style={{ backgroundColor: th.colors.primary }}
                    >
                      Botão
                    </span>
                    <span
                      className="px-1.5 py-0.5 rounded-md text-[9px] border"
                      style={{ borderColor: th.colors.border, backgroundColor: th.colors.surface }}
                    >
                      Card
                    </span>
                  </div>
                </div>

                <p className={`text-[11px] leading-relaxed mt-1 ${isSelected ? 'text-purple-50' : 'text-gray-500 dark:text-gray-400'}`}>
                  {th.description}
                </p>
              </div>

              <div className={`mt-3 pt-2 border-t text-[10px] font-semibold flex items-center justify-between ${
                isSelected ? 'border-white/20 text-purple-100' : 'border-gray-100 dark:border-drive-darkBorder text-gray-400'
              }`}>
                <span className="flex items-center gap-1">
                  <Sparkles className="w-3 h-3 text-amber-400" />
                  {isSelected ? t('syncModal.currentThemeBadge', 'Tema Ativo') : t('common.select', 'Selecionar')}
                </span>
                <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                  isSelected ? 'bg-white/20 text-white' : 'bg-gray-100 dark:bg-drive-darkBg text-gray-500 dark:text-gray-400'
                }`}>
                  {th.isDark ? 'Modo Escuro' : 'Modo Claro'}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="p-3 rounded-xl bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200/70 dark:border-purple-800/50 flex items-start gap-2.5 text-xs text-purple-800 dark:text-purple-300">
        <Sparkles className="w-4 h-4 text-purple-500 shrink-0 mt-0.5" />
        <span className="leading-relaxed">
          {t('syncModal.themeSwitchNote', '✨ As opções de tema são aplicadas instantaneamente e ficam salvas nas suas preferências deste dispositivo.')}
        </span>
      </div>
    </div>
  );
};
