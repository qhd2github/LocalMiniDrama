'use strict';

/**
 * 渲染进程桥：只暴露拖拽所需的最小能力。
 * 页面（http://127.0.0.1:port）拿不到磁盘路径，原生拖出必须由主进程 startDrag 完成。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lmdDrag', {
  /** 是否支持原生拖拽（网页版没有这个对象） */
  supported: true,
  /**
   * 开始一次原生文件拖拽，可拖到剪映 / Premiere / 资源管理器。
   * @param {string} absPath 磁盘绝对路径（由后端 /media/local-path 提供）
   * @returns {Promise<{ok:boolean, error?:string}>}
   */
  start: (absPath) => ipcRenderer.invoke('lmd:start-drag', String(absPath || '')),
});
