// Bounded next-turn work on explicit, immutable facts in a confirmed user
// message. Never parse generated prose, touch files or dispatch model calls.
const queries = {
  share: /^(?:(?:各项|各自|分别|各组|各地区|各自的|各项的)?占比(?:分别)?(?:是多少|多少|如何|呢)?|(?:what are the )?(?:percentage )?shares?)$/i,
  spread: /^(?:(?:最高和最低|最大和最小|最高与最低|最大与最小)?(?:差多少|相差多少|差值|差额|差距)(?:是多少|多少|呢)?|(?:what is the )?(?:range|spread|difference))$/i,
  total: /^(?:合计|总计|总数|总量|总共|加起来|一共|总销量|总销售额|平均值|均值|平均|总和|合计和平均值|total|average)(?:是多少|多少|呢)?$/i,
  pending: /^(?:还有哪些没(?:做|完成)|哪些还没完成|哪些没做完|剩余任务|未完成(?:的)?(?:任务|事项|有哪些)?|待办(?:事项|清单)?|what(?:'s| is) left|open tasks)(?:呢)?$/i,
  owners: /^(?:按负责人(?:分组|整理|汇总)|谁负责什么|各自负责什么|分工|负责人|group by owner|who owns what)(?:呢)?$/i,
};

export function requestedResult(text) {
  if (!text || text.length > 64) return;
  const query = text.trim().replace(/^(?:请|帮我|请帮我)?(?:算一下|算算|看一下|看看|列出|查一下)?/, '').replace(/[?？。！!]+$/, '');
  return Object.keys(queries).find(key => queries[key].test(query));
}

function quantities(text) {
  // Require a single measure and explicit compatible units. Percentages,
  // rates, negative quantities, dates and thousands separators are ambiguous.
  const m = /^(?:请)?(?:帮我)?(?:分析|比较|对比|看看|汇总|统计|整理|analyze |compare )?(?:一下)?(销量|销售额|订单量|人数|数量|支出|成本|收入|预算|库存|访问量|sales|orders|costs|revenue)\s*[:：]\s*(.+)$/i.exec(text);
  if (!m) return;
  const rows = m[2].split(/[，,、;；]/).map(part =>
    /^([\p{L}][\p{L} _-]{0,14}?)\s*(?:[:：=]\s*)?(\d{1,9}(?:\.\d{1,4})?)\s*(件|元|万元|人|个|单|台|次|units?|USD|CNY)$/iu.exec(part.trim()));
  if (rows.length < 2 || rows.length > 8 || rows.some(r => !r || r[3] !== rows[0][3]) ||
      new Set(rows.map(r => r[1])).size !== rows.length) return;
  const unit = rows[0][3], zh = /[\u3400-\u9fff]/.test(m[1]);
  const values = rows.map(r => Number(r[2]));
  const total = values.reduce((s, v) => s + v, 0);
  const number = n => String(Number(n.toFixed(4)));
  const amount = n => number(n) + (zh ? '' : ' ') + unit;
  const high = Math.max(...values), low = Math.min(...values);
  const names = v => rows.filter((_, i) => values[i] === v).map(r => r[1]).join(zh ? '、' : ', ');
  const results = {
    spread: () => high === low ? (zh ? '各项相同，差额为 ' : 'All equal. Difference ') + amount(0)
      : names(high) + ' ' + amount(high) + ' − ' + names(low) + ' ' + amount(low) + ' = ' + amount(high - low),
    total: () => (zh ? '合计 ' : 'Total ') + amount(total) + (zh ? '，平均约 ' : ', mean ≈ ') + amount(total / rows.length),
  };
  if (total > 0) results.share = () => rows.map((r, i) => r[1] + ' ' + number(100 * values[i] / total) + '%').join(zh ? '，' : ', ');
  const order = /^(汇总|统计)/.test(text) ? ['share', 'spread'] : ['share', 'spread', 'total'];
  return { results, order };
}

function tasks(text) {
  const m = /^(?:请)?(?:帮我)?(?:整理|总结|梳理|review |summarize )?(?:项目进度|任务清单|任务进度|tasks)\s*[:：]\s*([\s\S]+)$/i.exec(text);
  if (!m) return;
  const rows = m[1].split(/[;；\n]/).map(part =>
    /^([\p{L}]{1,16})\s*[:：]\s*([^:：()（）\n;；]{1,48}?)\s*(?:（(已完成|进行中|未完成|待办)）|\((done|open|pending|in progress)\))$/iu.exec(part.trim()));
  if (rows.length < 2 || rows.length > 10 || rows.some(r => !r)) return;
  const zh = /[\u3400-\u9fff]/.test(text);
  const jobs = rows.map(r => ({ owner: r[1], name: r[2], status: r[3] || r[4] }));
  const participants = [...new Set(jobs.map(j => j.owner))];
  const join = zh ? '；' : '; ';
  return { order: ['pending', 'owners'], results: {
    pending: () => jobs.filter(j => !/^(已完成|done)$/i.test(j.status))
      .map(j => j.owner + ' · ' + j.name).join(join) || (zh ? '已列任务全部完成' : 'All listed tasks are done'),
    owners: () => participants.map(owner => owner + ' · ' + jobs.filter(j => j.owner === owner)
      .map(j => j.name + ' (' + j.status + ')').join(zh ? '、' : ', ')).join(join),
  } };
}

export function prepareResults(text, budget, preference) {
  if (!budget || !text || text.length > 900 || /https?:|password|secret|token|密钥|密码|[<>\x60@]|不要|不必|无需|禁止/.test(text.toLowerCase())) return;
  const input = text.trim().replace(/[。.!！]$/, '');
  const source = quantities(input) || tasks(input);
  if (!source) return;
  const keys = [...new Set([preference, ...source.order])]
    .filter(k => k && source.order.includes(k) && source.results[k]).slice(0, Math.min(budget, 3));
  const results = new Map(keys.map(k => [k, source.results[k]()]));
  if (results.size) return { results, readyAt: Date.now(), expiresAt: Date.now() + 5 * 60_000 };
}
