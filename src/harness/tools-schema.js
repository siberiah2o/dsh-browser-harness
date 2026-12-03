/**
 * Tool catalog exposed to DeepSeek models via OpenAI-compatible `tools` schema.
 */

export const BROWSER_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'browser_observe',
      description:
        '观察当前受控标签页：为可见可交互元素建立 Set-of-Marks 数字编号 [ref]，提取页面标题、URL、滚动位置、可交互控件列表与正文摘要，并在视觉模式下截取带编号角标的实时画面。',
      parameters: {
        type: 'object',
        properties: {
          includeText: {
            type: 'boolean',
            description: '是否同时提取页面可读正文摘要（默认 true）'
          },
          focusSelector: {
            type: 'string',
            description: '可选 CSS 选择器，仅聚焦提取特定容器内的元素与文本'
          }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'browser_navigate',
      description: '控制当前标签页跳转到指定 URL，或执行后退 (back)、前进 (forward)、刷新 (reload)。',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: '要访问的完整 URL（如 https://github.com）。若使用 action 则可省略。'
          },
          action: {
            type: 'string',
            enum: ['goto', 'back', 'forward', 'reload'],
            description: '导航动作类型，默认 goto'
          }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'browser_click',
      description:
        '点击页面元素。优先传入最新 browser_observe 返回的 ref 编号；特殊场景（如 Canvas）可传入视口坐标 (x, y)。移动 AI 光标并展示点击波纹。',
      parameters: {
        type: 'object',
        properties: {
          ref: {
            type: 'integer',
            description: '目标元素的 [ref] 数字编号（推荐）'
          },
          x: {
            type: 'number',
            description: '可选视口横坐标（当无法通过 ref 定位时使用）'
          },
          y: {
            type: 'number',
            description: '可选视口纵坐标（当无法通过 ref 定位时使用）'
          },
          doubleClick: {
            type: 'boolean',
            description: '是否双击（默认 false）'
          },
          useCdp: {
            type: 'boolean',
            description: '是否强制通过 chrome.debugger (CDP) 派发硬件级鼠标事件（复杂组件点击无效时启用）'
          },
          reason: {
            type: 'string',
            description: '简短说明点击意图（将显示在 AI 光标旁，如 "点击搜索按钮"）'
          }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'browser_type',
      description:
        '在输入框、文本域或富文本区域中输入文字（兼容 React/Vue 受控组件）。可选择先清空已有内容并在输入后按回车。',
      parameters: {
        type: 'object',
        properties: {
          ref: {
            type: 'integer',
            description: '目标输入框的 [ref] 数字编号'
          },
          text: {
            type: 'string',
            description: '要输入的文本内容'
          },
          clearFirst: {
            type: 'boolean',
            description: '输入前是否清空原有内容（默认 true）'
          },
          pressEnter: {
            type: 'boolean',
            description: '输入完成后是否自动按下 Enter 键（默认 false）'
          },
          useCdp: {
            type: 'boolean',
            description: '是否强制使用 CDP Input.insertText 输入'
          }
        },
        required: ['ref', 'text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'browser_press_key',
      description: '在当前焦点或指定元素上按下键盘按键（如 Enter, Escape, Tab, ArrowDown, Backspace）。',
      parameters: {
        type: 'object',
        properties: {
          key: {
            type: 'string',
            description: '按键名称，如 "Enter", "Escape", "Tab", "ArrowDown", "PageDown"'
          },
          ref: {
            type: 'integer',
            description: '可选，先聚焦该 [ref] 元素再按键'
          },
          useCdp: {
            type: 'boolean',
            description: '是否使用 CDP 派发真实键盘事件'
          }
        },
        required: ['key']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'browser_scroll',
      description: '滚动页面或可滚动局部容器，并在滚动后自动刷新视口观测。',
      parameters: {
        type: 'object',
        properties: {
          direction: {
            type: 'string',
            enum: ['down', 'up', 'top', 'bottom'],
            description: '滚动方向'
          },
          amount: {
            type: 'number',
            description: '滚动的像素距离（默认约 0.75 屏高度，约 600px）'
          },
          ref: {
            type: 'integer',
            description: '可选，局部滚动容器内部元素的 [ref]'
          }
        },
        required: ['direction']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'browser_select',
      description: '为原生 <select> 下拉框选择指定值或文本选项。',
      parameters: {
        type: 'object',
        properties: {
          ref: {
            type: 'integer',
            description: '下拉框元素的 [ref] 编号'
          },
          value: {
            type: 'string',
            description: '选项的 value 值或可见显示文本'
          }
        },
        required: ['ref', 'value']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'browser_hover',
      description: '将鼠标悬停在指定 [ref] 元素上，用于展开悬停菜单或查看 Tooltip。',
      parameters: {
        type: 'object',
        properties: {
          ref: {
            type: 'integer',
            description: '目标元素的 [ref] 编号'
          }
        },
        required: ['ref']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'browser_wait',
      description: '等待页面异步渲染、动画结束或指定文本出现。',
      parameters: {
        type: 'object',
        properties: {
          seconds: {
            type: 'number',
            description: '等待秒数（0.5 ~ 10，默认 2）'
          },
          waitForText: {
            type: 'string',
            description: '可选，轮询等待页面中出现该文本即提前返回'
          }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'browser_tabs',
      description: '多标签页管理：列出当前窗口所有标签页、切换受控标签页、新建标签页或关闭指定标签页。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'switch', 'open', 'close'],
            description: '标签页操作类型'
          },
          tabId: {
            type: 'integer',
            description: 'switch 或 close 时传入的目标 tabId'
          },
          url: {
            type: 'string',
            description: 'open 新建标签页时要打开的 URL'
          }
        },
        required: ['action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'browser_cdp_diagnostics',
      description:
        '按需挂载 Chrome DevTools Protocol (CDP)，采集当前受控页的 Console 报错/日志与最近失败或异常的 Network 请求，适合调试前端页面。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['attach_and_read', 'read', 'detach'],
            description: 'attach_and_read 开启监听并读取缓冲日志；detach 卸载调试器恢复无黄条状态'
          }
        },
        required: ['action']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'browser_evaluate_js',
      description: '在受控页面上下文执行一段只读或辅助性 JavaScript 表达式并返回序列化结果（会触发安全确认）。',
      parameters: {
        type: 'object',
        properties: {
          expression: {
            type: 'string',
            description: 'JavaScript 表达式或函数体，例如 "document.title" 或 "(() => ({ count: document.querySelectorAll(\'tr\').length }))()"'
          },
          reason: {
            type: 'string',
            description: '向用户解释执行该脚本的用途'
          }
        },
        required: ['expression']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'ask_human',
      description:
        '暂停自动操控并请求用户人工接力或确认（用于登录账号、输入密码/2FA 验证码、完成图形验证码 CAPTCHA、支付确认或澄清模糊需求）。',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: '清晰告诉用户需要协助什么（例如："请在页面中完成登录或验证码校验，完成后点击继续"）'
          },
          category: {
            type: 'string',
            enum: ['login', 'captcha', 'payment', 'confirmation', 'question'],
            description: '接力原因分类'
          }
        },
        required: ['prompt']
      }
    }
  }
];
