---
description: "控制台的角色页：浏览、编辑和切换角色卡，并在全屏 Live2D 模型预览中拍摄头像。"
kind: "package-reference"
---

# @lucky/ui-settings-personas

[English](README.md) | 中文

## 概述

浏览角色库，并一键切换当前会话的角色。新建和编辑角色卡，覆盖身份、性格、说话风格、TTS 引擎与音色，以及 Live2D 词表——表情、情绪标签、闲置动作组和点击身体部位的反应。当角色解析到已安装的 Live2D 模型时，头像会打开全屏模型预览，可在其中取景并拍摄 PNG 头像。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

本页注册为控制台的 `personas` 页面（`order: 20`，图标 `nav-personas`），只在控制台窗口挂载。顶部卡片显示当前活跃会话绑定的角色；下方角色库网格列出 `~/.lucky/characters/` 下的全部角色，按当前角色优先、再按名称排序，带刷新按钮和新增角色瓦片。

点击卡片打开三步编辑器（身份、性格、Live2D 运行环境）。ID 从名字派生为 ASCII kebab slug，手动修改后不再自动派生，编辑已有角色时锁定。Live2D 模型留空时按角色 ID 查找。顶部头像就是头像控件：匹配到模型时打开全屏预览，可拖拽、缩放并拍摄 512×512 头像；未匹配时打开图片选择器，把上传图重新编码为最长边不超过 512 px 的 PNG data URL。保存时已有头像会保留，除非你新拍摄或上传了头像；匹配到模型且尚无头像的角色会尝试自动截取头部特写。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`client.tsx` 通过 `ctx.pages.register` 注册页面并惰性导入 `personas-panel.tsx`，面板在 store 之上保留新建/编辑的乐观覆盖，直到下一次列表刷新落地。保存调用 personas API（`createPersona`、`updatePersona`、`setPersonaAvatar`）；切换调用 `bindSessionPersona` 作用于当前会话 ID，失败时弹 toast。头像规则以纯函数形式放在 `avatar.ts`（`avatarClickMode`、`resolveAvatarSavePlan`、`previewPose`、`zoomPreviewView`、`fileToPngDataUrl`、`captureModelAvatar`），便于测试保存计划与预览取景；预览本身使用 `@lucky/live2d-stage`，按 Esc 关闭。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | 控制台页面注册（`personas`，顺序 20） |
| [`src/personas-panel.tsx`](src/personas-panel.tsx) | 当前角色主卡、角色库网格、切换与刷新 |
| [`src/persona-create-modal.tsx`](src/persona-create-modal.tsx) | 三步新建/编辑向导、头像工坊、Live2D 运行环境编辑器 |
| [`src/avatar.ts`](src/avatar.ts) | 头像保存计划、上传重编码、离屏头部截帧 |
| [`src/locales.ts`](src/locales.ts) | `personas` 命名空间文案（中/英） |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md) —— 本页挂载所用的控制台页面注册表。
- [@lucky/live2d-stage](../live2d-stage/README.zh.md) —— 模型预览与头像拍摄背后的舞台控制器。
- [@lucky/persona](../../persona/persona/README.zh.md) —— 这些编辑背后的角色 store 与提示词卡。
- [@lucky/ui-components](../ui-components/README.zh.md) —— 编辑器组合的共享 `FormModal` 与选择器。

-----

<a id="model-experience"></a>
## 模型体验

直接影响：角色的 `name`、`character`、`traits`、`voice`、情绪标签、表情与点击反应会在每个模型步骤渲染进 `lucky:persona` 系统提示词段，切换当前会话的角色会改变下一次组装时模型收到的卡片。

#### KV Cache 影响

编辑角色或切换会话绑定会在下一次组装时重写角色段，因此从该段起后续前缀缓存无法复用。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 角色头像存为 PNG data URL，因此上传图会缩放到最长边 512 px 并重新编码；非 PNG 源图会被转换。
- 角色尚无头像时的自动头部截帧是尽力而为：舞台启动失败或取帧为空时会保持未设置头像。
- 本页不提供删除角色的操作；移除角色需要删除其在 `~/.lucky/characters/` 下的目录。
- 在头像工坊中加载失败的模型会显示不可用状态，无法拍摄。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
