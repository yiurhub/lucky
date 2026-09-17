// The brand icon lives in the shared assets package, which both apps depend
// on. Importing it here makes vite emit it as a build asset, so this app keeps
// no copy of its own.
import luckyIcon from '@lucky/assets/favicon.ico';

export default luckyIcon;
