import { useState } from 'react';
import { MCP_ADD_COMMAND, MCP_URL } from '../content/mcp';

function CopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be denied; the text stays selectable.
    }
  };

  return (
    <div>
      <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{label}</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 overflow-x-auto whitespace-nowrap rounded-lg bg-gray-100 dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-gray-100">
          {value}
        </code>
        <button type="button" onClick={copy} className="btn-primary shrink-0" aria-label={`Copy ${label}`}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  );
}

export default function McpConnect() {
  return (
    <section id="mcp" className="scroll-mt-24 mt-16">
      <h2 className="text-2xl font-semibold text-gray-800 dark:text-gray-200 mb-2 text-center">
        Use my background with your AI
      </h2>
      <p className="text-center text-gray-700 dark:text-gray-300 mb-6 max-w-xl mx-auto">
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
