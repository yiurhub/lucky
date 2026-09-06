// Shared markdown renderer (chat bubble + session history modal).
// `html: false` refuses raw HTML even though chat content comes from
// the user's own LLM session. `breaks: true` translates single
// newlines into <br> for chatty replies.

import MarkdownIt from 'markdown-it';

// INTEGRATION(a14):接线占位 - markdown-it constructor compatibility
export const md = (MarkdownIt as any)({ html: false, breaks: true, linkify: true, typographer: true });
