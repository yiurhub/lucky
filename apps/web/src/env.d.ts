// The renderer's ambient surface: vite's client types plus the global
// `window.lucky` declaration, which lives in @lucky/contracts because the
// preload that implements it and the shared UI kit that calls it are separate
// bundles from this one.

/// <reference types="vite/client" />
import '@lucky/contracts/env'
