/**
 * Stateful DeepSeek Browser Agent Harness Loop.
 *
 * Manages:
 * - Multi-step ReAct / Tool-Use loop with DeepSeek SSE streaming
 * - Live `reasoning_content` (Thinking) & incremental tool call previews
 * - Checkpointed Pause / Take Over / Resume human handoff
 * - High-risk action & domain policy approval gates
 * - `ask_human` interactive handoff
 * - Durable UI timeline + wire-projected compacted message history
 */

import { MODEL_CATALOG, RUN_STATUS } from '../shared/constants.js';
import { resolveActiveModel, uid } from '../shared/protocol.js';
import { buildWireMessages } from '../shared/compaction.js';
import { streamDeepSeekCompletion } from './deepseek-client.js';
import { buildBrowserSystemPrompt } from './system-prompt.js';
import { BROWSER_TOOLS } from './tools-schema.js';

export class AgentLoop {
  /**
   * @param {object} deps
   * @param {() => Promise<object>} deps.getSettings
   * @param {object} deps.toolExecutor - Executor implementing `executeTool(call, context)` and `prepareInitialContext(tabId)`
   * @param {(snapshot: object) => void} deps.onStateChange
   * @param {typeof streamDeepSeekCompletion} [deps.llmStreamer]
   */
  constructor({ getSettings, toolExecutor, onStateChange, llmStreamer = streamDeepSeekCompletion }) {
    this.getSettings = getSettings;
    this.toolExecutor = toolExecutor;
    this.onStateChange = onStateChange;
    this.llmStreamer = llmStreamer;

    this.resetState();
  }

  resetState() {
    this.abortExecution();
    this.sessionId = uid('sess');
    this.status = RUN_STATUS.IDLE;
    this.controlledTabId = null;
    this.controlledTabInfo = null;
    this.stepCount = 0;
    this.maxSteps = 30;
    this.activeModel = null;
    /** @type {Array<object>} Internal conversation history for wire projection */
    this.history = [];
    /** @type {Array<object>} Rich UI timeline items */
    this.timeline = [];
    this.pendingApproval = null;
    this.pendingHuman = null;
    this.error = null;
    this.sessionApprovedHosts = new Set();
    this.usageTotals = {
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0
    };

    this._abortController = null;
    this._pauseGate = null;
    this._approvalResolver = null;
    this._humanResolver = null;
    this._takeoverOccurred = false;
    this._resumeNote = '';
    this._loopPromise = null;
    this._lastEmitMs = 0;
  }

  get isRunning() {
    return [
      RUN_STATUS.RUNNING,
      RUN_STATUS.PAUSED,
      RUN_STATUS.TAKEOVER,
      RUN_STATUS.WAITING_APPROVAL,
      RUN_STATUS.WAITING_HUMAN
    ].includes(this.status);
  }

  getSnapshot() {
    return {
      sessionId: this.sessionId,
      status: this.status,
      controlledTabId: this.controlledTabId,
      controlledTabInfo: this.controlledTabInfo,
      stepCount: this.stepCount,
      maxSteps: this.maxSteps,
      activeModel: this.activeModel,
      timeline: this.timeline,
      pendingApproval: this.pendingApproval,
      pendingHuman: this.pendingHuman,
      usageTotals: { ...this.usageTotals },
      error: this.error
    };
  }

  emit(throttled = false) {
    const now = Date.now();
    if (throttled && now - this._lastEmitMs < 60) {
      return;
    }
    this._lastEmitMs = now;
    try {
      this.onStateChange(this.getSnapshot());
    } catch {
      // Ignore listener errors
    }
  }

  setControlledTabInfo(info) {
    this.controlledTabInfo = info ? { ...this.controlledTabInfo, ...info } : null;
    this.emit(true);
  }

  /**
   * Start a new task or continue an existing conversation on `tabId`.
   * @param {object} params
   * @param {string} params.prompt
   * @param {number} params.tabId
   * @param {boolean} [params.resetHistory=false]
   */
  async startTask({ prompt, tabId, resetHistory = false }) {
    const cleanPrompt = (prompt || '').trim();
    if (!cleanPrompt) return;

    if (this.isRunning) {
      this.stop('已切换新任务');
      if (this._loopPromise) {
        try {
          await this._loopPromise;
        } catch {
          // Ignore prior loop exit
        }
      }
    }

    if (resetHistory) {
      this.resetState();
    }

    const settings = await this.getSettings();
    this.maxSteps = Math.max(1, Math.min(100, Number(settings.maxSteps) || 30));
    this.activeModel = resolveActiveModel(settings, MODEL_CATALOG);
    this.controlledTabId = tabId;
    this.error = null;
    this.pendingApproval = null;
    this.pendingHuman = null;

    // Fetch initial tab context header so DeepSeek immediately knows which tab it's on
    let tabHeader = '';
    if (this.toolExecutor?.getTabBrief && tabId) {
      try {
        const brief = await this.toolExecutor.getTabBrief(tabId);
        if (brief) {
          this.controlledTabInfo = brief;
          tabHeader = `\n\n[当前受控标签页上下文: tabId=${brief.id}, 标题="${brief.title || ''}", URL="${brief.url || ''}"]`;
        }
      } catch {
        // Ignore brief failure
      }
    }

    this.timeline.push({
      id: uid('usr'),
      type: 'user',
      text: cleanPrompt,
      timestamp: Date.now()
    });

    this.history.push({
      role: 'user',
      content: `${cleanPrompt}${tabHeader}`
    });

    this._abortController = new AbortController();
    this.status = RUN_STATUS.RUNNING;
    this.emit();

    if (this.toolExecutor?.onRunStatusChanged) {
      await this.toolExecutor.onRunStatusChanged(this.controlledTabId, this.status, {
        stepCount: this.stepCount,
        maxSteps: this.maxSteps
      });
    }

    this._loopPromise = this._runLoop(this._abortController.signal);
    return this._loopPromise;
  }

  pause() {
    if (this.status !== RUN_STATUS.RUNNING) return;
    this.status = RUN_STATUS.PAUSED;
    if (!this._pauseGate) {
      let resolver;
      const promise = new Promise((r) => {
        resolver = r;
      });
      this._pauseGate = { promise, resolve: resolver };
    }
    this.timeline.push({
      id: uid('sys'),
      type: 'system',
      level: 'info',
      text: '任务已暂停，点击「继续」恢复执行。',
      timestamp: Date.now()
    });
    this.emit();
    this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
      stepCount: this.stepCount,
      maxSteps: this.maxSteps
    });
  }

  takeover() {
    if (![RUN_STATUS.RUNNING, RUN_STATUS.PAUSED].includes(this.status)) return;
    this.status = RUN_STATUS.TAKEOVER;
    this._takeoverOccurred = true;
    if (!this._pauseGate) {
      let resolver;
      const promise = new Promise((r) => {
        resolver = r;
      });
      this._pauseGate = { promise, resolve: resolver };
    }
    this.timeline.push({
      id: uid('sys'),
      type: 'system',
      level: 'warn',
      text: '已进入人工接管（Take Over）模式：元素角标已隐藏，你可直接在网页中登录、过验证码或操作，完成后点击「交回 DeepSeek 继续」。',
      timestamp: Date.now()
    });
    this.emit();
    this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
      stepCount: this.stepCount,
      maxSteps: this.maxSteps
    });
  }

  resume(note = '') {
    if (this.status === RUN_STATUS.WAITING_HUMAN && this._humanResolver) {
      this.resolveHumanHandoff(note || '已完成操作，请继续。');
      return;
    }
    if (![RUN_STATUS.PAUSED, RUN_STATUS.TAKEOVER].includes(this.status)) return;

    this._resumeNote = (note || '').trim();
    this.status = RUN_STATUS.RUNNING;
    if (this._pauseGate) {
      const gate = this._pauseGate;
      this._pauseGate = null;
      gate.resolve();
    }
    this.timeline.push({
      id: uid('sys'),
      type: 'system',
      level: 'info',
      text: this._resumeNote ? `已交回控制权并附言：${this._resumeNote}` : '已恢复 DeepSeek 自动执行。',
      timestamp: Date.now()
    });
    this.emit();
    this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
      stepCount: this.stepCount,
      maxSteps: this.maxSteps
    });
  }

  stop(reason = '已手动停止任务') {
    this.abortExecution();
    if (this.isRunning) {
      this.status = RUN_STATUS.STOPPED;
      this.timeline.push({
        id: uid('sys'),
        type: 'system',
        level: 'warn',
        text: reason,
        timestamp: Date.now()
      });
      this.emit();
      this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
        stepCount: this.stepCount,
        maxSteps: this.maxSteps
      });
    }
  }

  abortExecution() {
    if (this._abortController) {
      try {
        this._abortController.abort();
      } catch {
        // Ignore
      }
      this._abortController = null;
    }
    if (this._pauseGate) {
      this._pauseGate.resolve();
      this._pauseGate = null;
    }
    if (this._approvalResolver) {
      this._approvalResolver({ decision: 'deny', userNote: '任务已终止' });
      this._approvalResolver = null;
      this.pendingApproval = null;
    }
    if (this._humanResolver) {
      this._humanResolver({ aborted: true, reply: '任务已终止' });
      this._humanResolver = null;
      this.pendingHuman = null;
    }
  }

  /**
   * Request explicit user approval for high-risk action or restricted domain.
   * @param {object} details
   * @returns {Promise<{ decision: 'allow_once'|'allow_domain'|'deny', userNote?: string }>}
   */
  async requestApproval(details) {
    const approvalObj = {
      id: uid('appr'),
      ...details,
      timestamp: Date.now()
    };
    this.pendingApproval = approvalObj;
    const prevStatus = this.status;
    this.status = RUN_STATUS.WAITING_APPROVAL;
    this.emit();
    this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
      stepCount: this.stepCount,
      maxSteps: this.maxSteps,
      approval: approvalObj
    });

    return new Promise((resolve) => {
      this._approvalResolver = (res) => {
        this._approvalResolver = null;
        this.pendingApproval = null;
        if (res.decision === 'allow_domain' && details.hostname) {
          this.sessionApprovedHosts.add(details.hostname.toLowerCase());
        }
        if (this.status === RUN_STATUS.WAITING_APPROVAL) {
          this.status = prevStatus === RUN_STATUS.WAITING_APPROVAL ? RUN_STATUS.RUNNING : RUN_STATUS.RUNNING;
        }
        this.emit();
        this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
          stepCount: this.stepCount,
          maxSteps: this.maxSteps
        });
        resolve(res);
      };
    });
  }

  resolveApproval(decision, userNote = '') {
    if (this._approvalResolver) {
      this._approvalResolver({ decision, userNote });
    }
  }

  /**
   * Pause loop for `ask_human` tool until user clicks Resume / submits reply.
   * @param {{ prompt: string, category?: string }} args
   */
  async requestHumanHandoff({ prompt, category = 'question' }) {
    const humanObj = {
      id: uid('hum'),
      prompt,
      category,
      timestamp: Date.now()
    };
    this.pendingHuman = humanObj;
    this.status = RUN_STATUS.WAITING_HUMAN;
    this.emit();
    this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
      stepCount: this.stepCount,
      maxSteps: this.maxSteps,
      human: humanObj
    });

    return new Promise((resolve) => {
      this._humanResolver = (res) => {
        this._humanResolver = null;
        this.pendingHuman = null;
        if (!res.aborted) {
          this.status = RUN_STATUS.RUNNING;
          this.emit();
          this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
            stepCount: this.stepCount,
            maxSteps: this.maxSteps
          });
        }
        resolve(res);
      };
    });
  }

  resolveHumanHandoff(reply = '') {
    if (this._humanResolver) {
      this._humanResolver({ aborted: false, reply: (reply || '').trim() || '用户已完成人工操作，请重新观察页面并继续。' });
    }
  }

  async _waitIfPaused(signal) {
    while (this._pauseGate && !signal.aborted) {
      await this._pauseGate.promise;
    }
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
  }

  async _runLoop(signal) {
    try {
      let stepsThisRun = 0;

      while (!signal.aborted) {
        await this._waitIfPaused(signal);

        if (stepsThisRun >= this.maxSteps) {
          this.status = RUN_STATUS.PAUSED;
          let resolver;
          const promise = new Promise((r) => {
            resolver = r;
          });
          this._pauseGate = { promise, resolve: resolver };
          this.timeline.push({
            id: uid('sys'),
            type: 'system',
            level: 'warn',
            text: `已达到单次最大步数上限 (${this.maxSteps} 步)。点击「继续」可再授权执行一轮。`,
            timestamp: Date.now()
          });
          this.emit();
          this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
            stepCount: this.stepCount,
            maxSteps: this.maxSteps
          });
          await this._waitIfPaused(signal);
          stepsThisRun = 0;
        }

        // Inject takeover recovery note if user manually interacted during Take Over
        if (this._takeoverOccurred || this._resumeNote) {
          const noteText = this._resumeNote
            ? `[系统提示：用户刚刚进行了人工接管/干预，留言："${this._resumeNote}"。页面状态可能已变化，请先调用 browser_observe 查看最新页面状态再继续。]`
            : `[系统提示：用户刚刚进行了人工接管（Take Over）并交回控制权，页面状态可能已更新，请先调用 browser_observe 获取最新元素编号再继续。]`;
          this._takeoverOccurred = false;
          this._resumeNote = '';
          this.history.push({
            role: 'user',
            content: noteText
          });
        }

        const settings = await this.getSettings();
        this.activeModel = resolveActiveModel(settings, MODEL_CATALOG);
        this.stepCount += 1;
        stepsThisRun += 1;

        this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
          stepCount: this.stepCount,
          maxSteps: this.maxSteps
        });

        const systemPrompt = buildBrowserSystemPrompt({
          supportsVision: this.activeModel.supportsVision,
          controlMode: settings.controlMode || 'hybrid'
        });

        const wireMessages = buildWireMessages({
          systemPrompt,
          history: this.history,
          supportsVision: this.activeModel.supportsVision,
          maxRetainedScreenshots: Number(settings.maxRetainedScreenshots ?? 2)
        });

        const assistantItem = {
          id: uid('asst'),
          type: 'assistant',
          reasoning: '',
          content: '',
          toolCalls: [],
          streaming: true,
          usage: null,
          timestamp: Date.now()
        };
        this.timeline.push(assistantItem);
        this.emit();

        const completion = await this.llmStreamer({
          apiKey: settings.apiKey,
          baseUrl: settings.baseUrl,
          model: this.activeModel.id,
          messages: wireMessages,
          tools: BROWSER_TOOLS,
          supportsThinking: this.activeModel.supportsThinking,
          reasoningEffort: settings.reasoningEffort || 'low',
          temperature: Number(settings.temperature ?? 0.2),
          signal,
          onDelta: (delta) => {
            if (delta.reasoningDelta) {
              assistantItem.reasoning += delta.reasoningDelta;
            }
            if (delta.contentDelta) {
              assistantItem.content += delta.contentDelta;
            }
            if (delta.toolCallPreview) {
              assistantItem.toolCalls = delta.toolCallPreview;
            }
            if (delta.usage) {
              assistantItem.usage = delta.usage;
            }
            this.emit(true);
          }
        });

        assistantItem.streaming = false;
        assistantItem.content = completion.content || '';
        if (typeof completion.reasoning_content === 'string') {
          assistantItem.reasoning = completion.reasoning_content;
        }
        assistantItem.toolCalls = completion.tool_calls.map((tc) => ({
          id: tc.id,
          name: tc.function.name,
          argumentsPreview: tc.function.arguments
        }));

        if (completion.usage) {
          assistantItem.usage = completion.usage;
          this._accumulateUsage(completion.usage);
        }
        this.emit();

        // Persist assistant turn into wire history (retaining `reasoning_content` for DeepSeek Thinking Mode!)
        const historyAssistant = {
          role: 'assistant',
          content: completion.content ?? '',
          tool_calls: completion.tool_calls
        };
        if (typeof completion.reasoning_content === 'string') {
          historyAssistant.reasoning_content = completion.reasoning_content;
        }
        this.history.push(historyAssistant);

        // If no tool calls were emitted, the agent has completed its response!
        if (!completion.tool_calls || completion.tool_calls.length === 0) {
          this.status = RUN_STATUS.COMPLETED;
          this.emit();
          await this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
            stepCount: this.stepCount,
            maxSteps: this.maxSteps
          });
          return;
        }

        // Execute tool calls sequentially (browser state is stateful!)
        const batchResults = [];

        for (const tc of completion.tool_calls) {
          await this._waitIfPaused(signal);

          let parsedArgs = {};
          let argParseError = null;
          try {
            parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch (e) {
            argParseError = `工具参数 JSON 解析失败: ${e.message}`;
          }

          const toolTimelineItem = {
            id: uid('tool'),
            type: 'tool',
            toolCallId: tc.id,
            toolName: tc.function.name,
            args: parsedArgs,
            status: 'running',
            summary: this._formatToolSummary(tc.function.name, parsedArgs),
            outputPreview: '',
            screenshotDataUrl: null,
            usedCdp: false,
            durationMs: 0,
            timestamp: Date.now()
          };
          this.timeline.push(toolTimelineItem);
          this.emit();

          const startedAt = Date.now();

          if (argParseError) {
            toolTimelineItem.status = 'error';
            toolTimelineItem.outputPreview = argParseError;
            toolTimelineItem.durationMs = Date.now() - startedAt;
            batchResults.push({
              toolCallId: tc.id,
              toolName: tc.function.name,
              output: argParseError
            });
            this.emit();
            continue;
          }

          // Special built-in `ask_human` tool handled directly with loop's handoff gate
          if (tc.function.name === 'ask_human') {
            const handoffRes = await this.requestHumanHandoff({
              prompt: parsedArgs.prompt || '需要你协助完成当前页面操作，完成后点击继续。',
              category: parsedArgs.category || 'question'
            });
            if (handoffRes.aborted || signal.aborted) {
              throw new DOMException('Aborted', 'AbortError');
            }
            const outText = `用户回复/操作结果: ${handoffRes.reply}\n[提示：如果用户在页面中执行了登录或点击，请立即调用 browser_observe 获取最新页面状态]`;
            toolTimelineItem.status = 'done';
            toolTimelineItem.outputPreview = handoffRes.reply;
            toolTimelineItem.durationMs = Date.now() - startedAt;
            batchResults.push({
              toolCallId: tc.id,
              toolName: tc.function.name,
              output: outText
            });
            this.emit();
            continue;
          }

          try {
            const execRes = await this.toolExecutor.executeTool(
              {
                id: tc.id,
                name: tc.function.name,
                args: parsedArgs
              },
              {
                tabId: this.controlledTabId,
                settings,
                supportsVision: this.activeModel.supportsVision,
                sessionApprovedHosts: this.sessionApprovedHosts,
                signal,
                requestApproval: (details) => this.requestApproval(details),
                updateTabId: (newTabId, tabInfo) => {
                  this.controlledTabId = newTabId;
                  if (tabInfo) this.controlledTabInfo = tabInfo;
                  this.emit(true);
                }
              }
            );

            toolTimelineItem.status = execRes.denied ? 'denied' : execRes.isError ? 'error' : 'done';
            toolTimelineItem.outputPreview = execRes.preview || (execRes.output || '').slice(0, 260);
            toolTimelineItem.screenshotDataUrl = execRes.screenshotDataUrl || null;
            toolTimelineItem.usedCdp = Boolean(execRes.usedCdp);
            toolTimelineItem.durationMs = Date.now() - startedAt;

            if (execRes.tabInfo) {
              this.controlledTabInfo = execRes.tabInfo;
            }

            batchResults.push({
              toolCallId: tc.id,
              toolName: tc.function.name,
              output: execRes.output || '(no output)',
              screenshotDataUrl: execRes.screenshotDataUrl || null,
              screenshotCaption: execRes.screenshotCaption || ''
            });
          } catch (err) {
            if (err?.name === 'AbortError' || signal.aborted) {
              throw err;
            }
            const errMsg = `工具执行异常 (${tc.function.name}): ${err?.message || String(err)}`;
            toolTimelineItem.status = 'error';
            toolTimelineItem.outputPreview = errMsg;
            toolTimelineItem.durationMs = Date.now() - startedAt;
            batchResults.push({
              toolCallId: tc.id,
              toolName: tc.function.name,
              output: errMsg
            });
          }

          this.emit();
        }

        this.history.push({
          role: 'tool_batch',
          results: batchResults
        });
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal.aborted) {
        if (this.status !== RUN_STATUS.STOPPED) {
          this.status = RUN_STATUS.STOPPED;
          this.emit();
        }
        return;
      }

      this.status = RUN_STATUS.ERROR;
      this.error = err?.message || String(err);
      this.timeline.push({
        id: uid('err'),
        type: 'system',
        level: 'error',
        text: this.error,
        timestamp: Date.now()
      });
      this.emit();
      await this.toolExecutor?.onRunStatusChanged?.(this.controlledTabId, this.status, {
        stepCount: this.stepCount,
        maxSteps: this.maxSteps,
        error: this.error
      });
    }
  }

  _accumulateUsage(u) {
    if (!u) return;
    this.usageTotals.promptTokens += Number(u.prompt_tokens || 0);
    this.usageTotals.completionTokens += Number(u.completion_tokens || 0);
    const cached =
      Number(u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0);
    this.usageTotals.cachedTokens += cached;
    const reasoning = Number(u.completion_tokens_details?.reasoning_tokens || 0);
    this.usageTotals.reasoningTokens += reasoning;
  }

  _formatToolSummary(name, args = {}) {
    switch (name) {
      case 'browser_observe':
        return args.focusSelector ? `观察页面区域 (${args.focusSelector})` : '观察当前页面元素与视觉快照';
      case 'browser_navigate':
        return args.action && args.action !== 'goto'
          ? `页面导航: ${args.action}`
          : `访问 ${args.url || ''}`;
      case 'browser_click':
        return args.reason
          ? `点击${args.ref != null ? ` [${args.ref}]` : ''} · ${args.reason}`
          : args.ref != null
            ? `点击元素 [${args.ref}]`
            : `点击坐标 (${args.x}, ${args.y})`;
      case 'browser_type':
        return `在 [${args.ref}] 输入 "${String(args.text || '').slice(0, 28)}${String(args.text || '').length > 28 ? '…' : ''}"`;
      case 'browser_press_key':
        return `按下按键 ${args.key}${args.ref != null ? ` (目标 [${args.ref}])` : ''}`;
      case 'browser_scroll':
        return `向${args.direction === 'up' ? '上' : args.direction === 'top' ? '顶部' : args.direction === 'bottom' ? '底部' : '下'}滚动页面`;
      case 'browser_select':
        return `在下拉框 [${args.ref}] 选择 "${args.value}"`;
      case 'browser_hover':
        return `悬停在元素 [${args.ref}]`;
      case 'browser_wait':
        return args.waitForText ? `等待文本 "${args.waitForText}"` : `等待 ${args.seconds || 2} 秒`;
      case 'browser_tabs':
        return `标签页操作: ${args.action}${args.tabId ? ` (#${args.tabId})` : ''}`;
      case 'browser_cdp_diagnostics':
        return `CDP 诊断 (${args.action})`;
      case 'browser_evaluate_js':
        return args.reason ? `执行脚本 · ${args.reason}` : '执行页面 JavaScript';
      case 'ask_human':
        return `请求人工接力: ${String(args.prompt || '').slice(0, 36)}`;
      default:
        return name;
    }
  }
}
