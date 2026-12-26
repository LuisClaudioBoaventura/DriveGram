import React from 'react';
import { Zap, Check, Sparkles, Clock, HardDrive, Sliders, Trash2 } from 'lucide-react';
import type { CacheDurationConfig, StreamingMode } from '../types/index.js';

interface PlaybackPreset {
  label: string;
  value: number;
  unit: 'minutes' | 'hours' | 'days';
}

interface PlaybackModeSectionProps {
  currentMode: StreamingMode;
  currentDuration: CacheDurationConfig;
  presets: PlaybackPreset[];
  customValue: number;
  setCustomValue: (v: number) => void;
  customUnit: 'minutes' | 'hours' | 'days';
  setCustomUnit: (u: 'minutes' | 'hours' | 'days') => void;
  savingDuration: boolean;
  onSaveDuration: (val?: number, unt?: 'minutes' | 'hours' | 'days') => void;
  onUpdateStreamingMode?: (mode: StreamingMode) => Promise<void>;
  localCacheSizeBytes: number;
  clearingCache: boolean;
  onClearCache: () => void;
  formatBytes: (bytes: number) => string;
}

export const PlaybackModeSection: React.FC<PlaybackModeSectionProps> = ({
  currentMode,
  currentDuration,
  presets,
  customValue,
  setCustomValue,
  customUnit,
  setCustomUnit,
  savingDuration,
  onSaveDuration,
  onUpdateStreamingMode,
  localCacheSizeBytes,
  clearingCache,
  onClearCache,
  formatBytes,
}) => {
  return (
    <div className="p-3 sm:p-4 rounded-2xl bg-gradient-to-br from-indigo-50/50 via-purple-50/30 to-blue-50/40 dark:from-drive-darkBg dark:to-drive-darkBg border border-indigo-100 dark:border-drive-darkBorder space-y-3 animate-in fade-in duration-150">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-2 font-bold text-xs text-indigo-700 dark:text-indigo-400">
          <Zap className="w-4 h-4 text-amber-500 shrink-0" />
          <span>Modo de Reprodução & Cache (Vídeos e Áudios)</span>
        </div>
        <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/80 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
          {currentMode === 'cloud_direct'
            ? '⚡ Streaming Nuvem'
            : currentMode === 'temp_cache'
            ? '⏳ Cache Temporário'
            : '💾 Cache Permanente'}
        </span>
      </div>

      <p className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed">
        Configure como suas mídias são reproduzidas no DriveGram. Escolha a estratégia ideal para economizar espaço ou acelerar o buffer, ajuste o tempo de retenção do cache temporário e limpe o armazenamento em disco:
      </p>

      {/* 3 Option Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
        <button
          type="button"
          onClick={() => onUpdateStreamingMode?.('cloud_direct')}
          className={`p-3.5 rounded-2xl border text-left transition-all flex flex-col justify-between relative ${
            currentMode === 'cloud_direct'
              ? 'bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-500/25 ring-2 ring-blue-400/40'
              : 'bg-white dark:bg-drive-darkSurface border-gray-200 dark:border-drive-darkBorder text-gray-700 dark:text-gray-300 hover:border-blue-400'
          }`}
        >
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="font-bold text-xs flex items-center gap-1.5">
                <Zap className={`w-3.5 h-3.5 ${currentMode === 'cloud_direct' ? 'text-amber-300' : 'text-amber-500'}`} />
                Nuvem Direta
              </span>
              {currentMode === 'cloud_direct' && <Check className="w-3.5 h-3.5 shrink-0" />}
            </div>
            <span className={`text-[11px] leading-tight block ${currentMode === 'cloud_direct' ? 'text-blue-100' : 'text-gray-500 dark:text-gray-400'}`}>
              <strong>Zero Download:</strong> Transmite em tempo real do Telegram sem gravar nada no disco rígido.
            </span>
          </div>
          <div className={`mt-2.5 pt-2 border-t text-[10px] font-semibold flex items-center gap-1 ${
            currentMode === 'cloud_direct' ? 'border-white/20 text-blue-200' : 'border-gray-100 dark:border-drive-darkBorder text-gray-400'
          }`}>
            <Sparkles className="w-3 h-3" />
            <span>Economia máxima de espaço</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onUpdateStreamingMode?.('temp_cache')}
          className={`p-3.5 rounded-2xl border text-left transition-all flex flex-col justify-between relative ${
            currentMode === 'temp_cache'
              ? 'bg-purple-600 text-white border-purple-600 shadow-md shadow-purple-500/25 ring-2 ring-purple-400/40'
              : 'bg-white dark:bg-drive-darkSurface border-gray-200 dark:border-drive-darkBorder text-gray-700 dark:text-gray-300 hover:border-purple-400'
          }`}
        >
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="font-bold text-xs flex items-center gap-1.5">
                <Clock className={`w-3.5 h-3.5 ${currentMode === 'temp_cache' ? 'text-purple-200' : 'text-purple-500'}`} />
                Cache Temporário
              </span>
              {currentMode === 'temp_cache' && <Check className="w-3.5 h-3.5 shrink-0" />}
            </div>
            <span className={`text-[11px] leading-tight block ${currentMode === 'temp_cache' ? 'text-purple-100' : 'text-gray-500 dark:text-gray-400'}`}>
              <strong>Auto-Limpeza:</strong> Salva no computador durante o uso e <strong>apaga após o tempo configurado</strong>.
            </span>
          </div>
          <div className={`mt-2.5 pt-2 border-t text-[10px] font-semibold flex items-center gap-1 ${
            currentMode === 'temp_cache' ? 'border-white/20 text-purple-200' : 'border-gray-100 dark:border-drive-darkBorder text-gray-400'
          }`}>
            <Clock className="w-3 h-3" />
            <span>{currentDuration.value} {currentDuration.unit === 'minutes' ? 'min' : currentDuration.unit === 'hours' ? 'h' : 'd'} de retenção</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onUpdateStreamingMode?.('local_cache')}
          className={`p-3.5 rounded-2xl border text-left transition-all flex flex-col justify-between relative ${
            currentMode === 'local_cache'
              ? 'bg-emerald-600 text-white border-emerald-600 shadow-md shadow-emerald-500/25 ring-2 ring-emerald-400/40'
              : 'bg-white dark:bg-drive-darkSurface border-gray-200 dark:border-drive-darkBorder text-gray-700 dark:text-gray-300 hover:border-emerald-400'
          }`}
        >
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="font-bold text-xs flex items-center gap-1.5">
                <HardDrive className={`w-3.5 h-3.5 ${currentMode === 'local_cache' ? 'text-emerald-200' : 'text-emerald-500'}`} />
                Cache Permanente
              </span>
              {currentMode === 'local_cache' && <Check className="w-3.5 h-3.5 shrink-0" />}
            </div>
            <span className={`text-[11px] leading-tight block ${currentMode === 'local_cache' ? 'text-emerald-100' : 'text-gray-500 dark:text-gray-400'}`}>
              <strong>Offline Local:</strong> Mantém os arquivos salvos para sempre na pasta <code>uploads/</code>.
            </span>
          </div>
          <div className={`mt-2.5 pt-2 border-t text-[10px] font-semibold flex items-center gap-1 ${
            currentMode === 'local_cache' ? 'border-white/20 text-emerald-200' : 'border-gray-100 dark:border-drive-darkBorder text-gray-400'
          }`}>
            <HardDrive className="w-3 h-3" />
            <span>Sem exclusão automática</span>
          </div>
        </button>
      </div>

      {/* Custom Time Picker for Cache */}
      <div className={`p-3 sm:p-4 rounded-2xl border transition-all ${
        currentMode === 'temp_cache'
          ? 'bg-white dark:bg-drive-darkSurface border-purple-200 dark:border-purple-900/60 shadow-sm'
          : 'bg-gray-50/70 dark:bg-drive-darkBg/50 border-gray-200 dark:border-drive-darkBorder opacity-90'
      }`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 mb-2.5">
          <span className="font-bold text-xs text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400 shrink-0" />
            <span>Configurar Tempo de Retenção do Cache Temporário</span>
          </span>
          <span className="text-[11px] font-semibold text-purple-600 dark:text-purple-400 self-start sm:self-auto">
            Atual: {currentDuration.value} {currentDuration.unit === 'minutes' ? 'minuto(s)' : currentDuration.unit === 'hours' ? 'hora(s)' : 'dia(s)'}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5 mb-3">
          {presets.map((p) => {
            const isSelected = currentDuration.value === p.value && currentDuration.unit === p.unit;
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => onSaveDuration(p.value, p.unit)}
                className={`px-2.5 py-1 rounded-xl text-xs font-semibold transition-all ${
                  isSelected
                    ? 'bg-purple-600 text-white shadow-sm'
                    : 'bg-gray-100 dark:bg-drive-darkBg hover:bg-purple-50 dark:hover:bg-purple-950/40 text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-drive-darkBorder'
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2.5 border-t border-gray-100 dark:border-drive-darkBorder">
          <span className="text-xs text-gray-500 dark:text-gray-400">
            Personalizar tempo exato:
          </span>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 w-full sm:w-auto">
            <div className="flex items-center gap-2 flex-1 sm:flex-initial min-w-0">
              <input
                type="number"
                min="1"
                max="999"
                value={customValue}
                onChange={(e) => setCustomValue(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className="w-16 sm:w-20 px-2.5 py-1.5 text-xs rounded-xl bg-gray-50 dark:bg-drive-darkBg border border-gray-200 dark:border-drive-darkBorder text-gray-800 dark:text-gray-100 font-semibold focus:outline-none focus:ring-2 focus:ring-purple-500"
              />

              <select
                value={customUnit}
                onChange={(e) => setCustomUnit(e.target.value as 'minutes' | 'hours' | 'days')}
                className="flex-1 sm:flex-initial px-2.5 sm:px-3 py-1.5 text-xs rounded-xl bg-black text-white border border-gray-800 font-semibold focus:outline-none focus:ring-2 focus:ring-purple-500 cursor-pointer"
              >
                <option value="minutes" className="bg-black text-white">Minutos</option>
                <option value="hours" className="bg-black text-white">Horas</option>
                <option value="days" className="bg-black text-white">Dias</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => onSaveDuration()}
              disabled={savingDuration}
              className="w-full sm:w-auto px-4 py-2 sm:py-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold text-xs shadow-sm transition-all disabled:opacity-50 flex items-center justify-center gap-1.5 shrink-0"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{savingDuration ? 'Salvando...' : 'Aplicar Tempo'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Cache Storage Meter & Instant Clear Button */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 p-3 rounded-2xl bg-white/80 dark:bg-drive-darkSurface border border-gray-200 dark:border-drive-darkBorder">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 shrink-0">
            <HardDrive className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <span className="text-xs font-bold text-gray-800 dark:text-gray-200 block truncate">
              Espaço em Cache Local (Disco): {formatBytes(localCacheSizeBytes)}
            </span>
            <span className="text-[11px] text-gray-500 dark:text-gray-400 block">
              Arquivos salvos na pasta <code>uploads/</code>
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={onClearCache}
          disabled={clearingCache || localCacheSizeBytes === 0}
          className="w-full sm:w-auto shrink-0 flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-bold text-xs transition-colors disabled:opacity-40"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>{clearingCache ? 'Limpando...' : 'Limpar Todo o Cache Agora'}</span>
        </button>
      </div>
    </div>
  );
};
