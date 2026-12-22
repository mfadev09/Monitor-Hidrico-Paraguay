import React, {useMemo, useState} from 'react';
import {Check, Copy, Download, ExternalLink} from 'lucide-react';

interface GeeCodeViewerProps {
  code: string;
  radiusKm: number;
  onCopySuccess?: () => void;
}

interface HighlightToken {
  text: string;
  className: string;
}

function tokenizeJsLine(line: string): HighlightToken[] {
  const trimmed = line.trim();
  if (trimmed.startsWith('//')) {
    return [{text: line, className: 'text-slate-400 italic'}];
  }

  // Split inline comment if outside quotes
  let codePart = line;
  let commentPart = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length - 1; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '/' && line[i + 1] === '/' && !inSingle && !inDouble) {
      codePart = line.slice(0, i);
      commentPart = line.slice(i);
      break;
    }
  }

  const tokens: HighlightToken[] = [];
  const regex =
    /('[^']*'|"[^"]*"|\b(?:var|function|return|true|false|null)\b|\b(?:ee|Map|ui|Export|print)\b|-?\d+(?:\.\d+)?(?:e\d+)?)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(codePart)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        text: codePart.slice(lastIndex, match.index),
        className: 'text-slate-100',
      });
    }
    const val = match[0];
    let cls = 'text-slate-100';
    if (val.startsWith("'") || val.startsWith('"')) {
      cls = 'text-emerald-300';
    } else if (/^(var|function|return|true|false|null)$/.test(val)) {
      cls = 'text-sky-300 font-medium';
    } else if (/^(ee|Map|ui|Export|print)$/.test(val)) {
      cls = 'text-amber-300 font-medium';
    } else {
      cls = 'text-cyan-300';
    }
    tokens.push({text: val, className: cls});
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < codePart.length) {
    tokens.push({text: codePart.slice(lastIndex), className: 'text-slate-100'});
  }
  if (commentPart) {
    tokens.push({text: commentPart, className: 'text-slate-400 italic'});
  }
  if (tokens.length === 0) {
    tokens.push({text: ' ', className: 'text-slate-100'});
  }
  return tokens;
}

export const GeeCodeViewer: React.FC<GeeCodeViewerProps> = ({
  code,
  radiusKm,
  onCopySuccess,
}) => {
  const [copied, setCopied] = useState(false);

  const lines = useMemo(() => code.split('\n'), [code]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      onCopySuccess?.();
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback copy via textarea
      const textarea = document.createElement('textarea');
      textarea.value = code;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      onCopySuccess?.();
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleDownload = () => {
    const blob = new Blob([code], {type: 'text/javascript;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `asuncion_srtm_${radiusKm.toFixed(1).replace('.', '_')}km_gee.js`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="apple-surface rounded-2xl overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08] bg-[#fafafa] dark:bg-white/[0.02]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="hidden sm:flex items-center gap-1.5 shrink-0" aria-hidden="true">
            <span className="w-2.5 h-2.5 rounded-full bg-[#ff5f57]/90" />
            <span className="w-2.5 h-2.5 rounded-full bg-[#febc2e]/90" />
            <span className="w-2.5 h-2.5 rounded-full bg-[#28c840]/90" />
          </div>
          <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7] truncate">
            Script Google Earth Engine
          </span>
          <span className="text-[11.5px] font-mono tabular-nums text-[#6e6e73] dark:text-[#a1a1aa] whitespace-nowrap">
            {lines.length} líneas · SRTM 30 m
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
          <button
            type="button"
            onClick={handleDownload}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 h-9 sm:h-8 px-3 text-xs font-medium text-[#1d1d1f] dark:text-[#f5f5f7] bg-white dark:bg-white/[0.08] border border-black/[0.1] dark:border-white/[0.12] rounded-full hover:bg-black/[0.03] dark:hover:bg-white/[0.14] active:scale-[0.97] transition-all whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Descargar .js
          </button>

          <a
            href="https://code.earthengine.google.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 h-9 sm:h-8 px-3 text-xs font-medium text-[#1d1d1f] dark:text-[#f5f5f7] bg-white dark:bg-white/[0.08] border border-black/[0.1] dark:border-white/[0.12] rounded-full hover:bg-black/[0.03] dark:hover:bg-white/[0.14] active:scale-[0.97] transition-all whitespace-nowrap shrink-0"
          >
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            Editor GEE
          </a>

          <button
            type="button"
            onClick={handleCopy}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 sm:h-8 px-3.5 text-xs font-semibold text-white bg-[#33658A] hover:bg-[#2F4858] dark:bg-[#33658A] dark:hover:bg-[#2F4858] rounded-full shadow-[0_1px_2px_rgba(51,101,138,0.3)] active:scale-[0.97] transition-all whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                Copiado
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                Copiar script
              </>
            )}
          </button>
        </div>
      </div>

      <div className="bg-slate-950 text-slate-100 overflow-x-auto max-h-[540px] overflow-y-auto">
        <table className="w-full border-collapse text-xs font-mono leading-relaxed">
          <tbody>
            {lines.map((line, index) => {
              const tokens = tokenizeJsLine(line);
              return (
                <tr key={index} className="hover:bg-slate-900/70">
                  <td className="select-none text-right text-slate-500 pl-4 pr-3 py-0.5 border-r border-slate-800/80 w-12 align-top">
                    {index + 1}
                  </td>
                  <td className="pl-4 pr-6 py-0.5 whitespace-pre align-top">
                    {tokens.map((tok, tIdx) => (
                      <span key={tIdx} className={tok.className}>
                        {tok.text}
                      </span>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
