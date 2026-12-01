/**
 * 农历：使用浏览器内置的中国历（Intl，ICU 数据），不引入农历算法库。
 * 完整移植自 D:\gce extension/src/core/utils/lunar.ts。
 */
(function () {
  const NUM = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const TENS = ['初', '十', '廿', '三'];
  const ZODIAC = {
    子: '鼠', 丑: '牛', 寅: '虎', 卯: '兔', 辰: '龙', 巳: '蛇',
    午: '马', 未: '羊', 申: '猴', 酉: '鸡', 戌: '狗', 亥: '猪',
  };

  /** 农历日：1 → 初一，10 → 初十，20 → 二十，21 → 廿一，30 → 三十 */
  function lunarDayName(day) {
    if (!Number.isInteger(day) || day < 1 || day > 30) return '';
    if (day === 10) return '初十';
    if (day === 20) return '二十';
    if (day === 30) return '三十';
    return TENS[Math.floor(day / 10)] + NUM[day % 10];
  }

  let fmt = null;

  /** 例：丙午马年 十月初五；浏览器不支持中国历时返回 '' */
  function formatLunar(date) {
    try {
      if (!fmt) fmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { year: 'numeric', month: 'long', day: 'numeric' });
      const parts = fmt.formatToParts(date);
      const get = (t) => {
        const p = parts.find((x) => x.type === t);
        return p ? p.value : '';
      };
      const month = get('month');
      const rawDay = get('day');
      const day = /^\d+$/.test(rawDay) ? lunarDayName(Number(rawDay)) : rawDay;
      if (!month || !day || /^\d/.test(month)) return '';
      const yearName = get('yearName');
      const year = yearName ? yearName + (ZODIAC[yearName.slice(-1)] || '') + '年 ' : '';
      return year + month + day;
    } catch {
      return '';
    }
  }

  window.GCE = window.GCE || {};
  window.GCE.lunar = { lunarDayName, formatLunar };
  window.GCE.lunar = { formatLunar };
})();
