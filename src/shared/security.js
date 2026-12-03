/**
 * Security Guardrails:
 * 1. Domain policy evaluation (allowlist / blocklist with wildcard support, e.g. `*.github.com`)
 * 2. High-risk browser action classification (payments, destructive actions, credential fields, raw JS execution)
 */

const RESTRICTED_PROTOCOLS = ['chrome:', 'edge:', 'about:', 'chrome-extension:', 'devtools:', 'view-source:'];

const HIGH_RISK_LABEL_PATTERNS = [
  // Payment / Checkout / Financial
  /\b(pay|checkout|purchase|buy\s*now|place\s*order|confirm\s*order|transfer|withdraw|subscribe|billing)\b/i,
  /(支付|付款|结账|立即购买|确认订单|提交订单|转账|提现|扣款|开通会员|充值)/,
  // Destructive / Account / Publish
  /\b(delete|remove\s*account|destroy|revoke|drop\s*table|unsubscribe|send\s*email|publish|deploy)\b/i,
  /(删除|注销|永久移除|清空|撤销权限|发送邮件|群发|发布上线|确认提交)/
];

const PASSWORD_OR_SECRET_PATTERNS = [
  /\b(password|passcode|passwd|secret|api[_\s-]?key|private[_\s-]?key|cvv|cvc|card\s*number|otp|verification\s*code)\b/i,
  /(密码|验证码|口令|私钥|安全码|银行卡号)/
];

/**
 * Match hostname against a pattern like `github.com` or `*.github.com` or `127.0.0.1`.
 * @param {string} hostname
 * @param {string} pattern
 * @returns {boolean}
 */
export function matchDomainPattern(hostname, pattern) {
  if (!hostname || !pattern) return false;
  const host = hostname.trim().toLowerCase();
  const pat = pattern.trim().toLowerCase();
  if (!pat) return false;
  if (pat === '*') return true;

  if (pat.startsWith('*.')) {
    const suffix = pat.slice(2);
    return host === suffix || host.endsWith(`.${suffix}`);
  }
  return host === pat;
}

/**
 * Evaluate whether the agent is allowed to navigate to or act on a URL.
 * @param {string} rawUrl
 * @param {object} settings
 * @param {Set<string>} [sessionApprovedHosts]
 * @returns {{ allowed: boolean, requiresApproval?: boolean, reason?: string, hostname?: string }}
 */
export function evaluateUrlPolicy(rawUrl, settings = {}, sessionApprovedHosts = new Set()) {
  if (!rawUrl) {
    return { allowed: false, reason: 'URL 为空' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: `无效的 URL: ${rawUrl}` };
  }

  if (RESTRICTED_PROTOCOLS.includes(parsed.protocol)) {
    return {
      allowed: false,
      reason: `浏览器内置安全页面 (${parsed.protocol}) 不允许扩展脚本直接注入，请先导航到普通网页（http/https）。`
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    return { allowed: true, hostname: '' };
  }

  if (sessionApprovedHosts.has(hostname)) {
    return { allowed: true, hostname };
  }

  const blocklist = Array.isArray(settings.domainBlocklist) ? settings.domainBlocklist : [];
  for (const pat of blocklist) {
    if (matchDomainPattern(hostname, pat)) {
      return {
        allowed: false,
        requiresApproval: true,
        hostname,
        reason: `域名 "${hostname}" 命中安全黑名单规则 (${pat})，涉及敏感站点需手动确认。`
      };
    }
  }

  if (settings.domainPolicy === 'allowlist-only') {
    const allowlist = Array.isArray(settings.domainAllowlist) ? settings.domainAllowlist : [];
    const matched = allowlist.some((pat) => matchDomainPattern(hostname, pat));
    if (!matched) {
      return {
        allowed: false,
        requiresApproval: true,
        hostname,
        reason: `当前启用仅白名单模式，域名 "${hostname}" 不在白名单中。`
      };
    }
  }

  return { allowed: true, hostname };
}

/**
 * Assess whether a tool call requires explicit Human-in-the-Loop confirmation before executing.
 * @param {string} toolName
 * @param {object} args
 * @param {object|null} elementMeta - Optional resolved interactive element metadata from DOM cache
 * @param {object} settings
 * @returns {{ highRisk: boolean, riskLevel: 'low'|'medium'|'high', reason?: string }}
 */
export function classifyActionRisk(toolName, args = {}, elementMeta = null, settings = {}) {
  if (settings.confirmHighRisk === false) {
    return { highRisk: false, riskLevel: 'low' };
  }

  // Arbitrary JavaScript execution in page context
  if (toolName === 'browser_evaluate_js') {
    return {
      highRisk: true,
      riskLevel: 'high',
      reason: '即将在当前页面执行自定义 JavaScript 脚本，请确认脚本内容安全。'
    };
  }

  const combinedText = [
    elementMeta?.text || '',
    elementMeta?.ariaLabel || '',
    elementMeta?.placeholder || '',
    elementMeta?.name || '',
    args?.reason || '',
    args?.selector || ''
  ].join(' ');

  // Typing into password / secret inputs
  if (toolName === 'browser_type') {
    const inputType = (elementMeta?.inputType || '').toLowerCase();
    if (inputType === 'password' || PASSWORD_OR_SECRET_PATTERNS.some((re) => re.test(combinedText))) {
      return {
        highRisk: true,
        riskLevel: 'high',
        reason: '检测到正在向密码/敏感凭据输入框填入内容，建议改用「手动接管 (Take Over)」或确认允许。'
      };
    }
  }

  // Clicking submit/payment/delete buttons
  if (toolName === 'browser_click' || toolName === 'cdp_click') {
    for (const re of HIGH_RISK_LABEL_PATTERNS) {
      if (re.test(combinedText)) {
        return {
          highRisk: true,
          riskLevel: 'high',
          reason: `目标元素包含高敏操作语义（"${(elementMeta?.text || elementMeta?.ariaLabel || combinedText).slice(0, 40).trim()}"），请确认是否执行点击。`
        };
      }
    }
  }

  // Pressing Enter on high-risk element
  if (toolName === 'browser_press_key' && /^(enter|return)$/i.test(args?.key || '')) {
    for (const re of HIGH_RISK_LABEL_PATTERNS) {
      if (re.test(combinedText)) {
        return {
          highRisk: true,
          riskLevel: 'medium',
          reason: '即将在敏感表单或按钮上按下 Enter 提交，请确认。'
        };
      }
    }
  }

  return { highRisk: false, riskLevel: 'low' };
}
