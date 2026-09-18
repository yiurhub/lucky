/** Credential-seam reads and writes. Secret values live in the host credential
 *  store (the dsh credentials provider — the managed document under the harness
 *  home, layered over the launch environment and the `.env` fallbacks);
 *  configuration only ever carries the reference name. A rotated value is
 *  picked up by the next resolve, so a writer never edits a config section. */
import { credentialRef, isCredentialRefName } from '@deepseek-ai/dsh-credentials';
import type { CredentialInfo } from '@deepseek-ai/dsh-credentials';
import type { Context } from '@deepseek-ai/cordis';

/** Store one secret under its reference name. A Windows rename race (AV scan
 *  on the freshly written temp) fails the atomic write with EPERM/EACCES/EBUSY
 *  — bounded retry rides those out; a persistent failure throws, so the caller
 *  decides whether it is fatal (a keyless provider vs a rejected form).
 *  A reference the launch environment supplies is read-only and refused by the
 *  seam, which surfaces here as the same throw. */
export async function setStoredCredential(ctx: Context, ref: string, value: string): Promise<void> {
  const seam = ctx.credentials;
  if (!seam) throw new Error('credential store unavailable');
  for (let attempt = 1; ; attempt++) {
    try {
      await seam.set(credentialRef(ref), value);
      return;
    } catch (e: any) {
      const code = (e as NodeJS.ErrnoException | null)?.code ?? '';
      if (attempt >= 3 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw e;
      await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
    }
  }
}

/** Presence of one credential reference, for configuration surfaces — the view
 *  has no slot a value could ride in. `configured` is what a resolve would
 *  answer, so a reference the launch environment supplies reads as set with
 *  nothing stored under it. A declared name outside the reference grammar is
 *  one nothing could ever resolve: it reads as unset rather than throwing. */
export async function describeStoredCredential(ctx: Context, ref: string): Promise<CredentialInfo> {
  const seam = ctx.credentials;
  if (!seam || !isCredentialRefName(ref)) return { configured: false, writable: false };
  return seam.describe(credentialRef(ref));
}
