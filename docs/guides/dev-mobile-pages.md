# 移动页面与浮层开发

架构与生命周期见 [移动端架构](/docs/architecture/mobile.md)。按本篇接入 router、安全区和键盘，不在业务页新增全局返回或键盘监听。

## 新增页面

1. 在功能域的 `pages/*.page.tsx` 中用 `definePage` 声明参数、match 和组件；参考相邻页面的 schema 与导入，页面由 glob 收集。
2. 按实例语义选择 single、params/getId 或 multi。参数经 schema 净化后保存到 history，不能把函数、编辑器实例或 UI 瞬态放进 params。
3. 通过 `usePage`、`usePageQuery` 和 `usePageStore` 读取本实例状态。服务端数据用页面 data/query，草稿和选择归本实例 store。
4. 用 `usePageLifecycle` 处理显示与恢复，用 `usePageResourceEffect` 持有不能在 Activity 隐藏时销毁的正文资源；依赖改变、淘汰和真正卸载仍要释放。
5. 需要结果时使用 `pushForResult` 与 `finish/cancel`；未保存离开使用页面守卫。返回由 navigator 仲裁，避免页面私自修改浏览器 history。

## 浮层与返回

1. 能使用 BottomSheet、ActionSheet、SnapSheet 或 MobileConfirmDialog 时直接使用，其返回和退场处理已内建。
2. 自建 Portal 浮层通过 `useSheetBackDismiss(open, dismiss, { confirm })` 登记；关闭、隐藏与卸载时释放，不自行监听 Android 返回。
3. 需要保活身份、结果回传、未保存守卫或深链时声明 `layer: "overlay"` 的路由页。主体 Sheet 先完成退场，再通过 onClose 调用 navigator。
4. 仅在有自定义保存屏障等返回语义时关闭容器默认 backDismiss，由页面 backHandler 接管；避免容器与页面相互触发返回。
5. 页面级浮层使用所属页面根容器作为 Portal 容器；浮层内部的子层继承当前 PortalScope。确认被较新页面盖住的旧浮层不会拦截返回。
6. 跨端编辑器浮层使用 `OverlayBackDismiss` 宿主服务，不从编辑器包导入移动 router。

## 安全区与键盘

1. 普通二级页面根使用 `mobile-kb-screen`，实际滚动区使用 `mobile-page-scroll`。外壳已按键盘可见区收缩，不要再扣一次键盘高度。
2. 让滚动内容的末尾占位承担安全区与面板遮挡；固定底栏自行承担安全区时声明 `data-page-footer`，避免重复留白。
3. 不随键盘收缩的 Sheet 内滚动使用 `mobile-kb-scroll` 或 `mobile-fixed-footer-scroll`。Tab 根使用 dock-pad，不在业务中复制 Dock 高度。
4. 配件栏、块操作栏和 PanContainer 只报告自身遮挡。插件页面使用 PluginPageShell，由外壳预留安全区，不再追加普通页面末尾占位。
5. 键盘与面板切换使用 `useKeyboardReservation` 和现有 controller。取消、退出或卸载时释放预留；需要唤起软键盘的聚焦保留在实际用户手势内。
6. 宽度布局使用当前窗口和容器，不以设备型号分叉。壳层消费 `useWindowClass`，页面内容用容器查询或自身测量；切档不得重建页面或草稿。

## 复用公共容器

- [PanContainer](/apps/mobile/docs/PanContainer组件使用说明.md)负责底部抽屉的手势容器。
- [SnapSheet](/apps/mobile/docs/SnapSheet组件使用说明.md)和 [ActionSheet](/apps/mobile/docs/ActionSheet组件使用说明.md)提供对应的交互与关闭契约。
- 正文复用现有编辑器 controller、阅读态和块选择接线，异步插入与替换使用 submission，不保存裸节点下标等待异步返回。

## 验证

按改动范围运行移动类型检查、直接相关的现有 router 或组件测试；原生改动再执行对应平台构建。真机验收覆盖返回顺序、未保存守卫、输入法组合、键盘切换、转屏和分屏。视觉与触感验收由用户完成，不以代码检查替代。
