/* 菜单常显：打开页面即可看到全部导航控件，不自动收回。
 * API 名保留为兼容壳（外部测试/扩展脚本可能调用），实际状态只有一种：常显。 */
(function (global) {
  'use strict';

  function show() {
    var root = document.getElementById('menu');
    if (!root) return;
    root.classList.add('is-visible');
    root.setAttribute('aria-hidden', 'false');
  }

  global.Menu = {
    init: show,
    show: show,
    hide: function () {},       // 菜单恒显，隐藏入口已停用
    toggle: function () {},     // 单击空白不再切换显隐
    resetTimer: function () {}, // 自动收起计时已移除
    pause: function () {},
    resume: function () {},
    isVisible: function () { return true; },
    isPaused: function () { return true; }
  };
})(window);
