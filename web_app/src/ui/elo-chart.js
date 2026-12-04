import { eloChartSeries } from '../scoring/elo.js';

function racerColor(index) {
  // Spread neighboring series around the color wheel, including beyond the first six.
  return `hsl(${Math.round((215 + index * 137.508) % 360)} 68% ${index % 2 ? 38 : 34}%)`;
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function svgNode(tag, attributes = {}) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

function select(i18n, label, options, value) {
  const wrapper = node('label', i18n.t(label));
  const input = node('select');
  for (const [key, title] of options) {
    const option = node('option', i18n.t(title));
    option.value = key;
    input.append(option);
  }
  input.value = value;
  wrapper.append(input);
  return { wrapper, input };
}

export function renderEloChart(container, elo, i18n, state) {
  if (!elo.timeline.length) return;
  const section = node('details', undefined, 'elo-history elo-disclosure');
  section.open = state.open ?? true;
  section.addEventListener('toggle', () => { if (section.isConnected) state.open = section.open; });
  const controls = node('div', undefined, 'elo-chart-controls');
  const types = [[false, 'elo.solo'], [true, 'elo.shared']]
    .filter(([shared]) => elo.standings.some((entry) => entry.shared === shared));
  const selected = state.selected ??= new Map();
  const pool = select(i18n, 'elo.chartPool', types.map(([shared, label]) => [String(shared), label]),
    String(types.some(([shared]) => shared === state.shared) ? state.shared : types[0][0]));
  const range = select(i18n, 'statistics.period', [['all', 'statistics.allTime'], ['50', 'elo.chartLast50']], state.range ?? 'all');
  controls.append(pool.wrapper, range.wrapper);
  const members = node('details', undefined, 'statistics-player-filter elo-chart-picker');
  const summary = node('summary');
  const choices = node('fieldset', undefined, 'statistics-player-options');
  members.append(summary, choices);
  controls.append(members);
  const plot = node('div');
  section.append(node('summary', i18n.t('elo.chartTitle')), controls, plot);
  container.append(section);

  const draw = () => {
    const shared = state.shared = pool.input.value === 'true';
    const contestants = elo.standings.filter((entry) => entry.shared === shared)
      .sort((a, b) => b.rating - a.rating || a.displayName.localeCompare(b.displayName))
      .map((entry, index) => ({ ...entry, color: racerColor(index) }));
    const available = new Set(contestants.map(({ key }) => key));
    const selection = new Set((selected.get(shared) ?? contestants.slice(0, 4).map(({ key }) => key))
      .filter((key) => available.has(key)));
    const updatePlot = () => {
      selected.set(shared, [...selection]);
      summary.textContent = i18n.t('elo.chartSelected', { count: selection.size });
      state.range = range.input.value;
      const start = state.range === '50' ? Math.max(0, elo.timeline.length - 50) : 0;
      plot.replaceChildren();
      drawPlot(plot, elo.timeline, contestants.filter(({ key }) => selection.has(key)), start, i18n);
    };
    choices.replaceChildren(node('legend', i18n.t('elo.chartChoose')));
    for (const contestant of contestants) {
      const { key, displayName } = contestant;
      const label = node('label', undefined, 'statistics-player-option');
      const checkbox = node('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selection.has(key);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selection.add(key); else selection.delete(key);
        updatePlot();
      });
      checkbox.value = key;
      label.append(checkbox, node('span', displayName));
      choices.append(label);
    }
    updatePlot();
  };
  pool.input.addEventListener('change', draw);
  range.input.addEventListener('change', draw);
  draw();
}

function drawPlot(container, timeline, contestants, start, i18n) {
  const keys = contestants.map(({ key }) => key);
  const history = eloChartSeries(timeline, keys, start);
  const series = contestants.map((entry) => ({ ...entry, points: history.get(entry.key) }));
  const visible = series.filter(({ points }) => points.length);
  if (!visible.length) {
    container.append(node('p', i18n.t(keys.length ? 'elo.chartEmpty' : 'elo.chartNoSelection')));
    return;
  }

  const width = 620, height = 260, left = 104, right = 18, top = 20, bottom = 45;
  const last = timeline.length - 1;
  const x = (index) => start === last ? (left + width - right) / 2
    : left + (index - start) / (last - start) * (width - left - right);
  let low = Infinity, high = -Infinity;
  for (const { points } of visible) for (const { rating } of points) {
    low = Math.min(low, rating);
    high = Math.max(high, rating);
  }
  const step = Math.max(25, Math.ceil((high - low) / 100) * 25);
  const min = Math.floor(low / step) * step;
  const max = Math.max(min + step, Math.ceil(high / step) * step);
  const y = (rating) => top + (max - rating) / (max - min) * (height - top - bottom);
  const date = new Intl.DateTimeFormat(i18n.locale, { dateStyle: 'medium' });
  const ratingText = new Intl.NumberFormat(i18n.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const tickText = new Intl.NumberFormat(i18n.locale);
  const title = i18n.t('elo.chartTitle');
  const svg = svgNode('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': title, class: 'statistics-line-svg elo-line-svg' });
  const graph = node('div', undefined, 'elo-plot');
  graph.append(svg);
  const text = (value, x, y, anchor = 'start') => {
    const label = node('span', value, `elo-axis-label ${anchor}`);
    label.setAttribute('aria-hidden', 'true');
    label.style.left = `${100 * x / width}%`;
    label.style.top = `${100 * y / height}%`;
    graph.append(label);
  };
  for (let tick = min; tick <= max; tick += step) {
    svg.append(svgNode('line', { x1: left, x2: width - right, y1: y(tick), y2: y(tick), class: 'statistics-axis' }));
    text(tickText.format(tick), left - 9, y(tick), 'end');
  }
  const firstDay = date.format(new Date(timeline[start].playedAt));
  const lastDay = date.format(new Date(timeline[last].playedAt));
  text(firstDay, firstDay === lastDay ? (left + width - right) / 2 : left, height - 17, firstDay === lastDay ? 'middle' : 'start');
  if (lastDay !== firstDay) text(lastDay, width - right, height - 17, 'end');
  series.forEach(({ points, color }) => {
    if (!points.length) return;
    const [first, ...later] = points;
    const path = [`M ${x(first.index)} ${y(first.rating)}`];
    for (const point of later) path.push(`H ${x(point.index)} V ${y(point.rating)}`);
    path.push(`H ${x(last)}`);
    svg.append(svgNode('path', { d: path.join(' '), stroke: color, class: 'statistics-line' }));
  });

  const cursor = svgNode('line', { y1: top, y2: height - bottom, class: 'elo-chart-cursor' });
  svg.append(cursor);
  const markers = svgNode('g');
  svg.append(markers);
  const figure = node('figure', undefined, 'statistics-chart elo-history-figure');
  const axisNote = node('small', i18n.t('elo.chartAxis'), 'statistics-chart-axis-note');
  const control = node('label', i18n.t('elo.chartCursor'), 'elo-chart-scrubber');
  const slider = node('input');
  slider.type = 'range'; slider.min = String(start); slider.max = String(last);
  slider.value = String(last); slider.disabled = start === last;
  control.append(slider);
  const readout = node('p', undefined, 'elo-chart-readout');
  const legend = node('div', undefined, 'statistics-line-legend elo-chart-legend');
  const read = () => {
    const index = Number(slider.value);
    cursor.setAttribute('x1', x(index)); cursor.setAttribute('x2', x(index));
    const label = i18n.t('elo.chartReadout', { race: tickText.format(index + 1), date: date.format(new Date(timeline[index].playedAt)) });
    readout.textContent = label;
    slider.setAttribute('aria-valuetext', label);
    markers.replaceChildren();
    legend.replaceChildren();
    series.forEach(({ displayName, points, color }) => {
      const point = points.findLast((candidate) => candidate.index <= index);
      const value = point ? ratingText.format(point.rating) : i18n.t('elo.chartNotRated');
      if (point) markers.append(svgNode('circle', { cx: x(index), cy: y(point.rating), r: 4, fill: color, class: 'statistics-point' }));
      const entry = node('span', displayName, 'statistics-legend-item');
      entry.style.color = color;
      entry.append(node('strong', value));
      legend.append(entry);
    });
  };
  slider.addEventListener('input', read);
  read();
  figure.append(graph, axisNote, control, readout, legend);
  container.append(figure);
}
