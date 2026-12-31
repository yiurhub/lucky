// CodeMirror-based code editor. Three flavours share the same shell:
// markdown (system prompt), JSON (config) and javascript (usage scripts).
// Value supports controlled (`value`) / uncontrolled (`defaultValue`) usage
// through the shared controllable-state cell.

import { useMemo } from 'react'
import CodeMirror, { EditorView } from '@uiw/react-codemirror'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { useControllableState } from './use-controllable-state'

export interface CodeEditorProps {
  /** Controlled source text. Omit for uncontrolled usage with `defaultValue`. */
  value?: string
  defaultValue?: string
  onValueChange?: (v: string) => void
  language: 'markdown' | 'json' | 'javascript'
  height?: string
  /** Fill the parent's remaining height (flex column panel) instead of a fixed height. */
  fill?: boolean
  id?: string
  placeholder?: string
  className?: string
}

export function CodeEditor({
  value,
  defaultValue,
  onValueChange,
  language,
  height = '220px',
  fill = false,
  id,
  placeholder,
  className,
}: CodeEditorProps): React.JSX.Element {
  const [current, setValue] = useControllableState<string>({
    value,
    defaultValue: defaultValue ?? '',
    onChange: onValueChange,
  })
  const extensions = useMemo(() => {
    const lang = language === 'json' ? json() : language === 'javascript' ? javascript() : markdown()
    return [lang, EditorView.lineWrapping]
  }, [language])
  return (
    <div
      className={['ui-code-editor', fill ? 'is-fill' : '', className].filter(Boolean).join(' ')}
      data-language={language}
    >
      <CodeMirror
        id={id}
        value={current}
        height={fill ? '100%' : height}
        extensions={extensions}
        placeholder={placeholder}
        basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true }}
        onChange={(next) => { setValue(next) }}
      />
    </div>
  )
}
