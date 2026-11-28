'use strict';
/*
 * 中文前置层（契约 v0.3.1 §3.3 / §5.4）
 * 固定顺序：NFKC → 去标点空白 → 去句尾语气词 → 同义词收敛 → 信号抽取
 *
 * 实现口径申报（与契约的对应关系，供审阅复核）：
 *   包级同义词**不改写 norm**，而是由 loader.expand() 展开成候选集后对 norm
 *   做「整条子串匹配」。效果等价于 §5.4「口语短语整条参与收敛，不会被去标点
 *   拆散」，且避免多个包各自改写 norm 造成互相污染。全局表只承载语气词 /
 *   疑问词 / 通用指代的识别，不放任何领域词。
 *
 * v1.4 修订（记账 #3 / #12）：
 *   - 句尾语气词补「吧」（契约第 2 章清单明文「呀啊哦嗯吧啦哈+」）。
 *   - extractName 收紧：最长 6 字 + 遇语气词/时间词截断，不再把
 *     「我叫小明啊今年三岁」整句吃成名字。
 *   - anaphora 去掉单字「那」，避免「那么/那样」误触话题继承。
 */
const Q_WORDS = ['什么', '怎么', '多久', '为什么', '哪', '谁', '吗', '呢', '么', '咋', '几', '能不能', '是不是', '要不要'];
const NEG_WORDS = ['不要', '别', '不用', '不想', '不必', '取消', '算了', '不打算'];
const ANA_WORDS = ['那个', '这个', '它', '再说说', '然后呢', '还有呢', '那要', '那多久', '这呢', '那呢'];
const TRAILING_TONE = /(呀|啊|哦|嗯|啦|哈|嘛|呗|咯|喽|嘞|吧)+$/u;
const KEEP = /[^\u4e00-\u9fff\u3400-\u4dbfA-Za-z0-9]/gu;
const NAME_CUT = /(啊|呀|哦|嗯|啦|吧|嘛|呗|今年|今天|是|的|了|岁|名字|叫|什么|谁|吗|呢|么)/u;

function normalize(input) {
  const raw = String(input == null ? '' : input).normalize('NFKC');
  let s = raw.replace(KEEP, '');
  s = s.replace(TRAILING_TONE, '');
  const isQuestion = /[?？]/.test(raw) || Q_WORDS.some((w) => raw.includes(w));
  // ★ isNegated 是只读软信号（v0.3.1 §5.8 / D-12），框架不得据此裁决
  const isNegated = NEG_WORDS.some((w) => raw.includes(w));
  const anaphora = ANA_WORDS.some((w) => raw.includes(w));
  const name = extractName(raw);
  return { input: raw, raw, norm: s, isQuestion, isNegated, anaphora, name };
}

function extractName(raw) {
  if (/我叫什么|我叫啥|我是谁|我的名字/.test(raw)) return null;
  const m = raw.match(/我叫([\u4e00-\u9fffA-Za-z0-9]{1,12})/u);
  if (!m) return null;
  // 任意位置遇语气词/时间词即截断，避免「我叫小明啊今年三岁」整句被吃成名字
  const cut = m[1].search(NAME_CUT);
  const n = (cut >= 0 ? m[1].slice(0, cut) : m[1]).slice(0, 6);
  return n || null;
}

module.exports = { normalize, Q_WORDS, NEG_WORDS, ANA_WORDS };
