const compact = new Intl.NumberFormat('en-IN', {notation:'compact', maximumFractionDigits:1});
const day = new Intl.DateTimeFormat('en-IN', {day:'numeric', month:'short', timeZone:'Asia/Kolkata'});

// Always include zero. Round the grid interval up, including for loss-only series.
export function profitScale(rows) {
  const values = rows.map(row => row.cumulativeNet);
  const low = Math.min(0, ...values), high = Math.max(0, ...values);
  const target = (high - low || 4) / 4;
  const power = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 2.5, 5, 10].find(n => n * power >= target) * power;
  const start = Math.floor(low / step), end = Math.ceil(high / step) || (low ? 0 : 4);
  const ticks = Array.from({length:end-start+1}, (_,i) => (end-i)*step);
  const position = value => 100 * (value / step - start) / (end - start);
  return {ticks, position};
}

export function profitBars(rows, {money, e}) {
  if (!rows?.length) return '<p class="chart-empty">No verified sessions to plot</p>';
  const {ticks, position} = profitScale(rows);
  const zero = position(0);
  const grid = ticks.map(t => `<span class="guide" style="bottom:${position(t)}%"><span>₹${Math.abs(t)>=1000?compact.format(t):t.toLocaleString('en-IN',{maximumFractionDigits:4})}</span></span>`).join('');
  const labels = new Set(Array.from({length:4}, (_,i) => Math.round(i*(rows.length-1)/3)));
  const bars = rows.map(({date, cumulativeNet}, i) => {
    const top = position(cumulativeNet), x = (i+.5)*100/rows.length;
    const short = day.format(new Date(date));
    const label = e(short + ' ' + date.slice(0,4) + ' · ' + money(cumulativeNet));
    return `<button type="button" class="session-bar" aria-label="${label}" tabindex="${i===rows.length-1?0:-1}"
      style="--bottom:${Math.min(top,zero)}%;--size:${Math.abs(top-zero)}%;--offset:${x}%">
      <span class="bar-tip" aria-hidden="true">${label}</span>
      ${labels.has(i)?`<span class="bar-date" aria-hidden="true">${e(short)}</span>`:''}
    </button>`;
  }).join('');
  return `<div class="plot" role="group" aria-label="Cumulative realized profit in rupees by session. Use left and right arrows for individual values.">${grid}${bars}</div>`;
}

export function bindProfitChart(root, range, history, format) {
  const select = root.querySelector('#chart-period'), chart = root.querySelector('.profit-bars');
  const update = () => {
    const rows = select.value==='all' ? history : history.slice(-Number(select.value));
    chart.innerHTML = profitBars(rows,format);
  };
  if (select && range && [...select.options].some(o => o.value===range)) {
    select.value = range;
    if (range !== 'all') update();
  }
  select?.addEventListener('change', update);
  chart.addEventListener('click', event => {
    event.target.closest('button')?.focus({preventScroll:true});
  });
  chart.addEventListener('keydown', event => {
    const buttons = [...chart.querySelectorAll('button')], i = buttons.indexOf(event.target);
    const next = {ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:buttons.length-1}[event.key];
    if (i<0 || !Number.isInteger(next)) return;
    event.preventDefault();
    buttons[Math.max(0,Math.min(next,buttons.length-1))].focus({preventScroll:true});
  });
  chart.addEventListener('focusin', ({target}) => {
    if (!target.matches('button')) return;
    chart.querySelector('[tabindex="0"]').tabIndex = -1;
    target.tabIndex = 0;
  });
}
