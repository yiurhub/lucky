/** The frozen module table a client plugin bundle's `require` resolves
 *  against — shared by the main document entry and the lightweight tray
 *  entry so both boot installed plugins against the same surface. */
import * as React from 'react'
import * as ReactDOMClient from 'react-dom/client'
import * as ReactJSXRuntime from 'react/jsx-runtime'
import * as uiPrimitives from '@lucky/ui-primitives'
import * as uiComponents from '@lucky/ui-components'
import * as clientRuntime from '@lucky/client-runtime'
import * as contractsTypes from '@lucky/contracts/types.js'

export const pluginModules = {
  'react': React,
  'react/jsx-runtime': ReactJSXRuntime,
  'react-dom/client': ReactDOMClient,
  '@lucky/ui-primitives': uiPrimitives,
  '@lucky/ui-components': uiComponents,
  '@lucky/client-runtime': clientRuntime,
  '@lucky/contracts/types.js': contractsTypes,
}
