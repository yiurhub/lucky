export interface ConfigLedger {
  readonly items: readonly { readonly id: string; readonly label: string }[]
  readonly itemControls: ReadonlySet<string>
  readonly bundles: ReadonlySet<string>
  readonly rows: ReadonlySet<string>
  readonly sections: readonly unknown[]
}
