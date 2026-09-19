// The wax-seal's state vocabulary. The save-phase machine maps onto it, so the
// type lives with the machine rather than with the component that draws it.
export type InspectorSealState = 'draft' | 'ready' | 'saving' | 'invalid' | 'dispatched' | 'declined'
