/* 菜单常显：打开页面即可看到全部导航控件，不自动收回。 */
(function (global) {
  'use strict';

  function init() {
    var root = document.getElementById('menu');
    if (!root) return;
    root.classList.add('is-visible');
    root.classList.remove('is-closing');
    root.setAttribute('aria-hidden', 'false');
  }

  global.Menu = {
    init: init,
    show: init,
    hide: function () {},
    toggle: function () {},
    resetTimer: function () {},
    pause: function () {},
    resume: function () {},
    isVisible: function () { return true; },
    isPaused: function () { return true; }
  };
})(window);
