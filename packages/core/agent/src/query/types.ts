/** Park verdict vocabulary — the only surviving surface of the removed loop
 *  types. `src/dsh/interaction.ts` maps dsh outcomes onto this shape. */
export type ResumeValue = {
  behavior?: 'allow' | 'deny';
  option?: string;
  destination?: string;
  feedback?: string;
  selected?: number;
  custom?: string;
  answers?: Record<string, string>;
};
