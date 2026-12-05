import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = mkdtempSync(join(tmpdir(), 'dabai-model-settings-'));
const settingsPath = join(tmpDir, 'llm.settings.json');

const prevEnv = {
  DABAI_LLM_SETTINGS_PATH: process.env.DABAI_LLM_SETTINGS_PATH,
  LLM_API_KEY: process.env.LLM_API_KEY,
  LLM_BASE_URL: process.env.LLM_BASE_URL,
  LLM_MODEL: process.env.LLM_MODEL,
  TOOL_LLM_MODEL: process.env.TOOL_LLM_MODEL,
};

process.env.DABAI_LLM_SETTINGS_PATH = settingsPath;
process.env.LLM_API_KEY = 'sk-env-default-12345678';
process.env.LLM_BASE_URL = 'https://env.example.com/v1/';
process.env.LLM_MODEL = 'env-base-model';
process.env.TOOL_LLM_MODEL = 'env-tool-model';

const {
  getLLMConfig,
  getModelSettingsView,
  maskApiKey,
  resetModelSettings,
  resolveTestLLMConfig,
  saveModelSettings,
} = await import('../vault/secrets.ts');

describe('brain/vault 模型自定义热配置与脱敏安全边界', () => {
  after(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('未自定义时读取 .env 默认配置，且视图仅返回脱敏掩码严防泄漏明文密钥', () => {
    const view = getModelSettingsView();
    assert.equal(view.source, 'env');
    assert.equal(view.baseUrl, 'https://env.example.com/v1');
    assert.equal(view.model, 'env-base-model');
    assert.equal(view.toolModel, 'env-tool-model');
    assert.equal(view.hasApiKey, true);
    assert.equal(view.apiKeyMasked, 'sk-e••••5678');
    assert.ok(!view.apiKeyMasked.includes('default'));
    assert.equal(maskApiKey('short'), '••••');
  });

  it('保存自定义模型热生效，二次只改模型名时留空 apiKey 会安全沿用原密钥', () => {
    const saved = saveModelSettings({
      baseUrl: 'https://api.moonshot.cn/v1/',
      model: 'kimi-k2.5',
      apiKey: 'sk-custom-secret-9988',
    });
    assert.equal(saved.source, 'custom');
    assert.equal(saved.baseUrl, 'https://api.moonshot.cn/v1');
    assert.equal(saved.model, 'kimi-k2.5');
    assert.equal(saved.toolModel, 'kimi-k2.5');
    assert.equal(saved.apiKeyMasked, 'sk-c••••9988');

    const live = getLLMConfig();
    assert.equal(live.apiKey, 'sk-custom-secret-9988');
    assert.equal(live.model, 'kimi-k2.5');

    // 只改主对话模型与工具调度模型、不传 apiKey，应保留原密钥
    const updated = saveModelSettings({
      model: 'gpt-4o',
      toolModel: 'gpt-4o-mini',
    });
    assert.equal(updated.model, 'gpt-4o');
    assert.equal(updated.toolModel, 'gpt-4o-mini');
    assert.equal(updated.apiKeyMasked, 'sk-c••••9988');
    assert.equal(getLLMConfig().apiKey, 'sk-custom-secret-9988');

    // 测试连接草稿解析：不落盘也能用草稿模型与地址覆盖
    const draft = resolveTestLLMConfig({ model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com/v1/' });
    assert.equal(draft.model, 'deepseek-flash');
    assert.equal(draft.baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(draft.apiKey, 'sk-custom-secret-9988');
  });

  it('拦截非法 API 地址与控制字符，且重置后完整回退 .env 默认配置', () => {
    assert.throws(() => saveModelSettings({ baseUrl: 'ftp://evil.example.com/v1' }), /仅支持 http/);
    assert.throws(() => saveModelSettings({ baseUrl: 'not-a-url' }), /格式无效/);
    assert.throws(() => saveModelSettings({ model: 'bad\nmodel' }), /格式不合法/);

    const restored = resetModelSettings();
    assert.equal(restored.source, 'env');
    assert.equal(restored.model, 'env-base-model');
    assert.equal(restored.baseUrl, 'https://env.example.com/v1');
    assert.equal(getLLMConfig().apiKey, 'sk-env-default-12345678');
  });
});
