import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'plugins'

const zh = {
  'page.label': '插件',
  'group.builtin': '内置插件',
  'search.menu': '搜索插件',
  'search.menuDescription': '在 npm 搜索 lucky-agent 插件',
  'search.title': '搜索插件',
  'search.description': '在 npm 搜索带 lucky-agent 标签的插件，选中后交给 dsh 的安装流程检查并安装。',
  'search.placeholder': '搜索 npm 上的 lucky-agent 插件',
  'search.aria': '搜索插件',
  'search.action': '搜索',
  'search.noResults': '没有找到带 lucky-agent 的包。',
  'search.failed': '搜索失败',
  'search.install': '安装',
  'common.close': '关闭',
  // Overrides over dsh's plugin-manager copy: this page installs lucky plugins only.
  'dsh.installExisting': '安装 lucky 插件',
  'dsh.installExistingDescription': '支持 npm 包、Git 仓库和本地目录（仅限 lucky 插件）',
  'dsh.installDescription': '输入 lucky 插件的 npm 包名、Git 仓库地址或本地目录路径。',
  'dsh.installSpecPlaceholder': '例如 lucky-plugin-example',
  'dsh.installGuideIdTitle': '填入 lucky 插件 npm 包名',
  'dsh.installGuideIdExample': 'lucky-plugin-example',
  'dsh.installGuideIdHint': '插件包名即 npm 包名；包必须声明 lucky 插件面（lucky 字段或 lucky-agent 关键字）。',
  'dsh.installGuideSafety': '请确认插件来源可信。lucky 插件在本机以你的权限运行，来源不明的插件可能损坏 Lucky，或读取和泄露你的数据。',
  'dsh.installUpgradeNotice': '仅支持 lucky 插件；版本更新请使用插件详情页的版本列表。',
  'dsh.installProblemNotBundle': '这个包不能作为 lucky 插件安装：{reason}',
  'dsh.installProblemShipped': '该插件随 Lucky 内置提供，升级 Lucky 即可获得新版本',
  'dsh.reasonManagementRequired': 'lucky 内置或只读插件，不能停用或卸载',
  'dsh.reasonUnaddressable': '只读项，不能停用或卸载',
} as const

const en = {
  'page.label': 'Plugins',
  'group.builtin': 'Built-in plugins',
  'search.menu': 'Search plugins',
  'search.menuDescription': 'Search npm for lucky-agent plugins',
  'search.title': 'Search plugins',
  'search.description': 'Search npm for packages tagged lucky-agent; the chosen one goes through dsh’s install flow.',
  'search.placeholder': 'Search npm for lucky-agent plugins',
  'search.aria': 'Search plugins',
  'search.action': 'Search',
  'search.noResults': 'No lucky-agent packages found.',
  'search.failed': 'Search failed',
  'search.install': 'Install',
  'common.close': 'Close',
  'dsh.installExisting': 'Install a lucky plugin',
  'dsh.installExistingDescription': 'Supports npm packages, Git repositories, and local directories (lucky plugins only)',
  'dsh.installDescription': 'Enter a lucky plugin’s package name, Git repository address, or local directory path.',
  'dsh.installSpecPlaceholder': 'for example lucky-plugin-example',
  'dsh.installGuideIdTitle': 'Enter the lucky plugin’s npm package name',
  'dsh.installGuideIdExample': 'lucky-plugin-example',
  'dsh.installGuideIdHint': 'The plugin package name is the npm package name; the package must declare a lucky plugin face (a lucky manifest field or the lucky-agent keyword).',
  'dsh.installGuideSafety': 'Install only plugins you trust: lucky plugins run with your permissions and can damage Lucky or leak your data.',
  'dsh.installUpgradeNotice': 'Lucky plugins only; update through the version list on the plugin page.',
  'dsh.installProblemNotBundle': 'This package cannot be installed as a lucky plugin: {reason}',
  'dsh.installProblemShipped': 'This plugin ships with Lucky; upgrading Lucky updates it',
  'dsh.reasonManagementRequired': 'Built-in or read-only lucky plugin; it cannot be switched off or uninstalled',
  'dsh.reasonUnaddressable': 'Read-only; it cannot be switched off or uninstalled',
} as const

export const zhDict: Record<string, string> = zh
export const enDict: Record<string, string> = en

export const t = bindMessages(NS)

registerMessages(NS, { zh, en })
