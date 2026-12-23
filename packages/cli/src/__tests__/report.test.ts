import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const mockHomedir = vi.fn();

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof import('node:os')>('node:os');
  return {
    ...actual,
    homedir: () => mockHomedir(),
  };
});

let homeDir: string;

beforeEach(async () => {
  homeDir = join(tmpdir(), `aiusage-report-${Date.now()}`);
  mockHomedir.mockReturnValue(homeDir);
  await mkdir(homeDir, { recursive: true });
});

afterEach(async () => {
  await rm(homeDir, { recursive: true, force: true });
});

describe('buildLocalReport', () => {
  it('discovers Gemini logs, Copilot VS Code workspace sessions, and Antigravity metadata in all-history reports', async () => {
    await mkdir(join(homeDir, '.gemini', 'tmp', 'project-a'), { recursive: true });
    await writeFile(
      join(homeDir, '.gemini', 'tmp', 'project-a', 'logs.json'),
      JSON.stringify([
        { type: 'user', timestamp: '2025-06-30T12:38:58.048Z' },
      ], null, 2),
    );

    await writeFile(
      join(homeDir, '.gemini', 'tmp', 'project-a', 'session.json'),
      JSON.stringify({
        data: {
          model: 'gemini-2.5-pro',
          messages: [
            {
              timestamp: '2025-09-17T12:40:13.941Z',
              usageMetadata: {
                promptTokenCount: 100,
                candidatesTokenCount: 50,
                cachedContentTokenCount: 20,
                thoughtsTokenCount: 5,
              },
            },
          ],
        },
      }, null, 2),
    );

    const workspaceDir = join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'workspaceStorage', 'ws-1');
    await mkdir(join(workspaceDir, 'chatSessions'), { recursive: true });
    await writeFile(
      join(workspaceDir, 'workspace.json'),
      JSON.stringify({ folder: 'file:///Users/test/Copilot%20Project' }, null, 2),
    );
    await writeFile(
      join(workspaceDir, 'chatSessions', 'session-1.json'),
      JSON.stringify({
        requests: [
          {
            requestId: 'copilot-1',
            response: [{ value: 'Done' }],
            timestamp: Date.parse('2025-10-22T12:45:42.785Z'),
            modelId: 'copilot/claude-sonnet-4.5',
          },
        ],
      }, null, 2),
    );

    await mkdir(join(homeDir, '.gemini', 'antigravity', 'brain', 'session-a'), { recursive: true });
    await writeFile(
      join(homeDir, '.gemini', 'antigravity', 'brain', 'session-a', 'task.md.metadata.json'),
      JSON.stringify({ updatedAt: '2025-12-10T12:36:31.732646Z' }, null, 2),
    );

    const { buildLocalReport } = await import('../report.js');
    const report = await buildLocalReport('all');

    expect(report.daysWithData).toBe(4);
    expect(report.daily.map((day) => day.usageDate)).toEqual([
      '2025-06-30',
      '2025-09-17',
      '2025-10-22',
      '2025-12-10',
    ]);
  });

  it('discovers and reports Kimi Code usage from time-based usage.record lines', async () => {
    const sessionDir = join(
      homeDir,
      '.kimi-code',
      'sessions',
      'wd_aiusage_123456789abc',
      'session-1',
    );
    const agentDir = join(sessionDir, 'agents', 'main');
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      join(sessionDir, 'state.json'),
      JSON.stringify({ workDir: '/Users/test/Projects/AI/aiusage' }),
    );
    await writeFile(
      join(agentDir, 'wire.jsonl'),
      JSON.stringify({
        type: 'usage.record',
        model: 'kimi-code/k3',
        usage: {
          inputOther: 1_000_000,
          output: 100_000,
          inputCacheRead: 2_000_000,
          inputCacheCreation: 0,
        },
        usageScope: 'turn',
        time: Date.parse('2026-07-17T12:00:00Z'),
      }),
    );

    const { buildLocalReport } = await import('../report.js');
    const report = await buildLocalReport('all');

    expect(report.daily.map(day => day.usageDate)).toEqual(['2026-07-17']);
    expect(report.bySource).toContainEqual(
      expect.objectContaining({
        source: 'moonshot/kimi-code',
        eventCount: 1,
        inputTokens: 1_000_000,
        cachedInputTokens: 2_000_000,
        outputTokens: 100_000,
      }),
    );
  });

  it('limits all-history discovery and output to the selected Trae edition', async () => {
    const traeDir = join(homeDir, '.aiusage', 'trae-cache', 'sessions');
    const geminiDir = join(homeDir, '.gemini', 'tmp', 'other-project');
    await Promise.all([
      mkdir(traeDir, { recursive: true }),
      mkdir(geminiDir, { recursive: true }),
    ]);
    await writeFile(join(traeDir, 'session.json'), JSON.stringify({
      schemaVersion: 1,
      source: 'trae-cn-local-rpc',
      syncedAt: '2026-07-19T00:00:00Z',
      sessionId: 'trae-session',
      project: '/Users/test/Projects/trae',
      events: [{
        messageId: 'trae-message',
        timestamp: '2026-01-15T12:00:00Z',
        model: 'GPT-5.4',
        inputTokens: 100,
        cachedInputTokens: 200,
        cacheWriteTokens: 0,
        outputTokens: 10,
        reasoningOutputTokens: 0,
      }],
    }));
    await writeFile(join(geminiDir, 'session.json'), JSON.stringify({
      data: {
        model: 'gemini-2.5-pro',
        messages: [{
          timestamp: '2025-01-01T12:00:00Z',
          usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
        }],
      },
    }));

    const { buildLocalReport } = await import('../report.js');
    const report = await buildLocalReport('all', { tools: ['trae-cn'] });

    expect(report.requestedDays).toBe(1);
    expect(report.daily.map(day => day.usageDate)).toEqual(['2026-01-15']);
    expect(report.bySource.map(source => source.source)).toEqual(['openai/trae-cn']);
    expect(report.totals.totalTokens).toBe(310);
  });

  it('discovers Kiro chats in all-history report aggregation', async () => {
    const day = '2025-08-01';
    const dir = join(
      homeDir,
      'Library',
      'Application Support',
      'Kiro',
      'User',
      'globalStorage',
      'kiro.kiroagent',
    );
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'chat-01.chat'),
      JSON.stringify({
        metadata: {
          startTime: `${day}T09:00:00.000Z`,
          modelId: 'gpt-4.1',
          executionId: 'kiro-report-1',
        },
      }),
      'utf-8',
    );

    const { buildLocalReport } = await import('../report.js');
    const report = await buildLocalReport('all');

    expect(report.daily.map((d) => d.usageDate)).toContain(day);
    expect(report.bySource).toContainEqual(
      expect.objectContaining({
        source: 'kiro/kiro',
        eventCount: 1,
      }),
    );
  });

  it('discovers Kiro session json files in all-history report aggregation', async () => {
    const day = '2026-08-02';
    const dir = join(homeDir, '.kiro', 'sessions', 'cli');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'session-01.json'),
      JSON.stringify({
        session_id: 'session-01',
        created_at: `${day}T13:00:00.000Z`,
        updated_at: `${day}T13:20:00.000Z`,
        session_state: {
          rts_model_state: {
            model_info: {
              model_id: 'claude-opus-4.6',
            },
          },
        },
      }),
      'utf-8',
    );

    const { buildLocalReport } = await import('../report.js');
    const report = await buildLocalReport('all');

    expect(report.daily.map((d) => d.usageDate)).toContain(day);
    expect(report.bySource).toContainEqual(
      expect.objectContaining({
        source: 'kiro/kiro',
        eventCount: 1,
      }),
    );
  });

  it('does not use Kiro session credit estimates when explicitly disabled', async () => {
    process.env.KIRO_USE_CREDIT_COST = 'false';
    const day = '2026-01-27';
    const dir = join(homeDir, '.kiro', 'sessions', 'cli');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'session-credits.json'),
      JSON.stringify({
        session_id: 'session-credits-01',
        created_at: `${day}T10:00:00.000Z`,
        updated_at: `${day}T10:10:00.000Z`,
        session_state: {
          conversation_metadata: {
            user_turn_metadatas: [
              {
                metering_usage: [
                  { value: 0.5, unit: 'credit' },
                  { value: 0.75, unit: 'credit' },
                ],
              },
            ],
          },
        },
      }),
      'utf-8',
    );

    const { buildLocalReport } = await import('../report.js');
    const report = await buildLocalReport('today', { dates: [day] });

    expect(report.totals.estimatedCostUsd).toBe(0);
  });

  it('uses Kiro session credit estimates when explicitly enabled', async () => {
    process.env.KIRO_USE_CREDIT_COST = 'true';
    const day = '2026-01-27';
    const dir = join(homeDir, '.kiro', 'sessions', 'cli');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'session-credits.json'),
      JSON.stringify({
        session_id: 'session-credits-01',
        created_at: `${day}T10:00:00.000Z`,
        updated_at: `${day}T10:10:00.000Z`,
        session_state: {
          conversation_metadata: {
            user_turn_metadatas: [
              {
                metering_usage: [
                  { value: 0.5, unit: 'credit' },
                  { value: 0.75, unit: 'credit' },
                ],
              },
            ],
          },
        },
      }),
      'utf-8',
    );

    const { buildLocalReport } = await import('../report.js');
    const report = await buildLocalReport('today', { dates: [day] });

    expect(report.totals.estimatedCostUsd).toBe(0.05);
  });
});

describe('Trae CLI filters', () => {
  it('supports the 6-month range and expands the Trae alias to both editions', async () => {
    const { parseReportRange } = await import('../report.js');
    const { parseToolSelection } = await import('../scan.js');

    expect(parseReportRange('6m')).toBe('6m');
    expect(parseToolSelection('trae')).toEqual(['trae-cn', 'trae-intl', 'trae']);
    expect(parseToolSelection('trae-cn,trae-intl')).toEqual(['trae-cn', 'trae-intl']);
  });

  it('accepts kiro as a selectable tool', async () => {
    const { parseToolSelection } = await import('../scan.js');

    // scanDates 注册了 product 'kiro'，允许列表必须同步，否则 --tool kiro 会报 Unknown tool
    expect(parseToolSelection('kiro')).toEqual(['kiro']);
    expect(parseToolSelection('kiro,claude-code')).toEqual(['kiro', 'claude-code']);
  });
});

describe('calculateBreakdownCost', () => {
  it('only trusts scanner cost when the selected catalog version matches', async () => {
    const { calculateBreakdownCost } = await import('../report.js');
    const { catalog } = await import('@aiusage/shared');
    const breakdown = {
      provider: 'openai' as const,
      product: 'codex' as const,
      channel: 'cli' as const,
      model: 'gpt-5.6-sol',
      project: '/tmp/project',
      eventCount: 2,
      inputTokens: 500_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 20_000,
      reasoningOutputTokens: 0,
      costUSD: 4.1,
      pricingVersion: catalog.version,
    };

    expect(calculateBreakdownCost(breakdown, new Set(), catalog)).toBe(4.1);

    const warnings = new Set<string>();
    const futureCatalog = { ...catalog, version: 'future-catalog' };
    expect(calculateBreakdownCost(breakdown, warnings, futureCatalog)).toBe(2.4);
    expect([...warnings]).toEqual(['gpt-5.6-sol 的阶梯价格已按每事件平均输入量估算。']);
  });

  it('prices local Codex GPT-5.5 usage', async () => {
    const { calculateBreakdownCost } = await import('../report.js');
    const warnings = new Set<string>();

    const cost = calculateBreakdownCost({
      provider: 'openai',
      product: 'codex',
      channel: 'cli',
      model: 'gpt-5.5',
      project: '/tmp/project',
      eventCount: 1,
      inputTokens: 1_000_000,
      cachedInputTokens: 1_000_000,
      cacheWriteTokens: 0,
      outputTokens: 500_000,
      reasoningOutputTokens: 0,
    }, warnings);

    expect(cost).toBe(33.5);
    expect([...warnings]).toEqual([]);
  });

  it('trusts Trae international vendor cost across catalog versions', async () => {
    const { calculateBreakdownCost } = await import('../report.js');
    const { catalog } = await import('@aiusage/shared');
    const warnings = new Set<string>();

    const cost = calculateBreakdownCost({
      provider: 'openai',
      product: 'trae-intl',
      channel: 'ide',
      model: 'gpt-5.4',
      project: 'unknown',
      eventCount: 1,
      inputTokens: 100,
      cachedInputTokens: 200,
      cacheWriteTokens: 0,
      outputTokens: 20,
      reasoningOutputTokens: 0,
      costUSD: 0.25,
      pricingVersion: 'older-cli',
    }, warnings, { ...catalog, version: 'future-catalog' });

    expect(cost).toBe(0.25);
    expect([...warnings]).toEqual([]);
  });

  it('trusts OpenCode provider-reported cost across catalog versions', async () => {
    const { calculateBreakdownCost } = await import('../report.js');
    const { catalog } = await import('@aiusage/shared');
    const warnings = new Set<string>();

    const cost = calculateBreakdownCost({
      provider: 'openai',
      product: 'opencode',
      channel: 'cli',
      model: 'gpt-5.6',
      project: '/tmp/project',
      eventCount: 1,
      inputTokens: 100,
      cachedInputTokens: 20,
      cacheWriteTokens: 0,
      outputTokens: 10,
      reasoningOutputTokens: 0,
      costUSD: 0.42,
      pricingVersion: 'opencode-provider',
    }, warnings, { ...catalog, version: 'future-catalog' });

    expect(cost).toBe(0.42);
    expect([...warnings]).toEqual([]);
  });

  it('estimates Codex auto-review with gpt-5.4 pricing', async () => {
    const { calculateBreakdownCost } = await import('../report.js');
    const warnings = new Set<string>();

    const cost = calculateBreakdownCost({
      provider: 'openai',
      product: 'codex',
      channel: 'cli',
      model: 'codex-auto-review',
      project: '/tmp/project',
      eventCount: 1,
      inputTokens: 1_000_000,
      cachedInputTokens: 1_000_000,
      cacheWriteTokens: 0,
      outputTokens: 1_000_000,
      reasoningOutputTokens: 0,
    }, warnings);

    expect(cost).toBe(28);
    // codex-auto-review 是 catalog 里的显式 alias → gpt-5.4，按 exact 处理，不应有 warning
    expect([...warnings]).toEqual([]);
  });

  it('estimates legacy aggregated GPT-5.6 usage from average per-event input', async () => {
    const { calculateBreakdownCost } = await import('../report.js');
    const warnings = new Set<string>();

    const cost = calculateBreakdownCost({
      provider: 'openai',
      product: 'codex',
      channel: 'cli',
      model: 'gpt-5.6-sol',
      project: '/tmp/project',
      eventCount: 2,
      inputTokens: 400_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 20_000,
      reasoningOutputTokens: 0,
      costUSD: 0,
    }, warnings);

    expect(cost).toBe(2);
    expect([...warnings]).toEqual(['gpt-5.6-sol 的阶梯价格已按每事件平均输入量估算。']);
  });
});

it('discovers compressed Codex history, projects and activity across local dates', async () => {
  const { zstdCompressSync } = await import('node:zlib');
  const { buildLocalReport } = await import('../report.js');
  const { buildActivityReport } = await import('../activity.js');
  const { discoverProjects } = await import('../project.js');
  const dir = join(homeDir, '.codex', 'sessions', '2026', '12', '11');
  await mkdir(dir, { recursive: true });
  const records = [
    { type: 'session_meta', payload: { id: 'test', cwd: '/work/档案' } },
    { type: 'turn_context', payload: { model: 'gpt-6.3-astra', cwd: '/work/档案' } },
    { type: 'event_msg', timestamp: '2026-12-12T01:00:00', payload: { type: 'user_message', message: 'test' } },
    { type: 'event_msg', timestamp: '2026-12-12T01:00:01', payload: {
      type: 'token_count', info: { last_token_usage: { input_tokens: 2100, cached_input_tokens: 100, output_tokens: 100 } },
    } },
  ];
  await writeFile(join(dir, 'rollout-test.jsonl.zst'), zstdCompressSync(records.map(r => JSON.stringify(r)).join('\n')));
  const report = await buildLocalReport('all', { tools: ['codex'] });
  expect(report.daily.map(d => d.usageDate)).toEqual(['2026-12-12']);
  expect(report.totals.totalTokens).toBe(2200);
  const activity = await buildActivityReport('all', { dates: ['2026-12-12'] });
  expect(activity.totals.userMessageCount).toBe(1);
  expect(await discoverProjects()).toContainEqual(expect.objectContaining({ name: '档案' }));
});
