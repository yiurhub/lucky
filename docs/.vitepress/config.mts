import { defineConfig } from 'vitepress'

export default defineConfig({
  lang: 'zh-CN',
  title: 'Lucky 插件开发',
  description: 'lucky-agent Cordis 插件开发指南 — 客户端、宿主、托盘、主题与发布',
  base: '/plugin-docs/',
  srcExclude: ['agents/**'],
  lastUpdated: true,
  themeConfig: {
    nav: [
      { text: '指南', link: '/guide/what-is-a-lucky-plugin' },
      { text: 'API', link: '/api/client-context' },
      { text: '示例', link: '/examples/minimal-client-plugin' },
      { text: '成熟度', link: '/reference/maturity' },
    ],
    sidebar: {
      '/guide/': [
        { text: '开始', items: [
          { text: '什么是 lucky 插件', link: '/guide/what-is-a-lucky-plugin' },
          { text: '快速开始', link: '/guide/getting-started' },
          { text: '包结构', link: '/guide/package-anatomy' },
        ] },
        { text: '开发', items: [
          { text: '客户端插件', link: '/guide/client-plugins' },
          { text: '宿主插件', link: '/guide/host-plugins' },
          { text: 'Bundle 与 Profile', link: '/guide/bundles-and-profiles' },
          { text: '样式与主题', link: '/guide/styling' },
        ] },
        { text: '交付', items: [
          { text: '安装与更新', link: '/guide/installing-and-updating' },
          { text: '开发与发布流程', link: '/guide/development' },
          { text: '发布', link: '/guide/publishing' },
          { text: '测试', link: '/guide/testing' },
          { text: '安全模型', link: '/guide/security' },
        ] },
      ],
      '/api/': [
        { text: 'API 参考', items: [
          { text: '客户端 Context', link: '/api/client-context' },
          { text: '宿主 Context', link: '/api/host-context' },
          { text: 'Slots', link: '/api/slots' },
          { text: '窗口与页面', link: '/api/windows-and-pages' },
          { text: 'Live2D / 宠物窗口', link: '/api/pet-window' },
          { text: '托盘菜单', link: '/api/tray' },
          { text: '主题与令牌', link: '/api/theme-and-tokens' },
          { text: 'Contracts', link: '/api/contracts' },
          { text: '插件管理器 API', link: '/api/plugin-manager' },
        ] },
      ],
      '/examples/': [
        { text: '示例', items: [
          { text: '最小客户端插件', link: '/examples/minimal-client-plugin' },
          { text: '宿主托盘插件', link: '/examples/host-tray-plugin' },
          { text: '客户端 + 宿主完整插件', link: '/examples/full-plugin' },
        ] },
      ],
      '/reference/': [
        { text: '参考', items: [
          { text: '成熟度与缺口', link: '/reference/maturity' },
          { text: '令牌参考', link: '/reference/tokens' },
          { text: '兼容性', link: '/reference/compatibility' },
          { text: '故障排查', link: '/reference/troubleshooting' },
        ] },
      ],
    },
    search: { provider: 'local' },
    outline: { level: [2, 3] },
    footer: { message: 'lucky-agent plugins — Cordis, dsh-shaped.', copyright: 'MIT' },
  },
})
