import type { AgentTool } from '../types.ts';

export const getCurrentTimeTool: AgentTool = {
  name: 'get_current_time',
  title: '当前时间',
  category: 'system',
  riskTier: 'L0',
  description: '获取当前日期与时间',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  async execute() {
    return new Date().toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
      dateStyle: 'full',
      timeStyle: 'medium',
    });
  },
};

export const timeTools: AgentTool[] = [getCurrentTimeTool];
