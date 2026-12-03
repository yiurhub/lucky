/** Hand a URL to the operating system's default browser. Delegates to the same
 *  maintained opener dsh's web bundle uses (`open`, PowerShell Start-Process on
 *  Windows) instead of `cmd /c start`: cmd splits an unquoted command line at
 *  the first `&`, which silently truncates OAuth query strings and drops
 *  `client_id`. A machine with no browser must not take the caller down. */
import open from 'open'

export async function openDefaultBrowser(url: string): Promise<void> {
  try {
    await open(url)
  } catch {
    /* no launcher — the caller's printed URL is the fallback */
  }
}
