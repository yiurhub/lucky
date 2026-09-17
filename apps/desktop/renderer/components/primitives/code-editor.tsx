// CodeMirror-based code editor. Three flavours share the same shell:
// markdown (system prompt), JSON (config) and javascript (usage scripts).

import { useMemo } from 'react';
import CodeMirror, { EditorView } from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';

export interface CodeEditorProps {
  value: string;
  onChange: (v: string) => void;
  language: 'markdown' | 'json' | 'javascript';
  height?: string;
  id?: string;
  placeholder?: string;
}

export function CodeEditor({
  value,
  onChange,
  language,
  height = '220px',
  id,
  placeholder,
}: CodeEditorProps): React.JSX.Element {
  const extensions = useMemo(() => {
    const lang = language === 'json' ? json() : language === 'javascript' ? javascript() : markdown();
    return [lang, EditorView.lineWrapping];
  }, [language]);
  return (
    <div className="ui-code-editor" data-language={language}>
      <CodeMirror
        id={id}
        value={value}
        height={height}
        extensions={extensions}
        placeholder={placeholder}
        basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true }}
        onChange={onChange}
      />
    </div>
  );
}
