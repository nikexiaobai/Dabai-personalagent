/**
 * @dabai/shared：跨端共享类型与协议的唯一出口。
 * 按领域拆分在同级文件中；新增类型请放进对应领域文件，并保持此处统一 re-export。
 * 注：内部相对路径保持无扩展名，以兼容 Vite / tsx / Metro 三种解析器。
 */
export * from './common';
export * from './notification';
export * from './agent';
export * from './session';
export * from './memory';
export * from './task';
export * from './wechat';
export * from './system';
export * from './events';
