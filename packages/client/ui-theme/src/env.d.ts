// The renderer's ambient surface, for a program that typechecks this package
// without the desktop app around it: vite's asset declarations (`*.module.css`,
// `*.svg`, ...) and `window.lucky`, which the preload exposes and
// @lucky/contracts declares.

/// <reference types="vite/client" />
import '@lucky/contracts/env'
