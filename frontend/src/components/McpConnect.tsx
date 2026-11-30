import { useEffect, useRef, useState } from 'react';
import { MCP_ADD_COMMAND, MCP_URL } from '../content/mcp';

type CopyState = 'idle' | 'copied' | 'failed';

function CopyRow({ label, value }: { label: string; value: string }) {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = async () => {
    if (timer.current) clearTimeout(timer.current);
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('failed');
    }
    timer.current = setTimeout(() => setState('idle'), 2000);
  };

  return (
    <div>
      <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{label}</p>
      <div className="flex items-center gap-2">
        <code
          tabIndex={0}
          className="flex-1 overflow-x-auto whitespace-nowrap rounded-lg bg-gray-100 dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500"
        >
          {value}
        </code>
        <button type="button" onClick={copy} className="btn-primary shrink-0">
          {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy'}
          <span className="sr-only"> {label}</span>
        </button>
        <span role="status" className="sr-only">
          {state === 'copied' ? `${label} copied` : state === 'failed' ? `${label} copy failed` : ''}
        </span>
      </div>
    </div>
  );
}

export default function McpConnect() {
  return (
    <section id="mcp" className="scroll-mt-24 mt-24">
      <h2 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 mb-2 text-center">
        Use my background with your AI
      </h2>
      <p className="text-center text-gray-600 dark:text-gray-400 mb-6 max-w-xl mx-auto">
        Add my public MCP server to your AI client to search my background and fetch my resume. No
        keys needed.
      </p>
      <div className="card max-w-3xl mx-auto space-y-4">
        <CopyRow label="MCP URL" value={MCP_URL} />
        <CopyRow label="Claude Code" value={MCP_ADD_COMMAND} />
      </div>
    </section>
  );
}
