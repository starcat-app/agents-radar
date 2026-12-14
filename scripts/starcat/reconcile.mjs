import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { shanghaiDate, loadUpstreamEdition, makeBatches, publishBatches } from './publish.mjs';

const validDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
export function plan(manifest, today, explicit = '', days = 7) {
  if (!validDate(today) || (explicit && (!validDate(explicit) || explicit > today))) throw Error('invalid edition date');
  if (!Array.isArray(manifest?.dates)) throw Error('invalid upstream manifest');
  const entries = new Map();
  for (const entry of manifest.dates) {
    if (!validDate(entry.date) || !Array.isArray(entry.reports) || entry.reports.some(r => typeof r !== 'string') || entries.has(entry.date)) throw Error('invalid manifest entry');
    entries.set(entry.date, entry.reports);
  }
  const start = new Date(Date.parse(today) - (days - 1) * 86400000).toISOString().slice(0, 10);
  const dates = explicit ? [explicit] : [...new Set([...entries.keys()].filter(d => d >= start && d <= today).concat(today))].sort();
  return dates.map(date => ({date, reports: entries.get(date) ?? null}));
}
export function verifyManifest(entry, edition) {
  const actual = new Set(edition.reports.map(r => r.category + (r.language === 'en' ? '-en' : '')));
  const standard = /^(ai-cli|ai-agents|ai-infra|ai-web|ai-trending|ai-hn|ai-ph|ai-arxiv|ai-hf|ai-community|ai-weekly|ai-monthly)(-en)?$/;
  const expected = new Set(entry.reports.filter(r => standard.test(r)));
  if (!expected.size || expected.size !== actual.size || [...expected].some(r => !actual.has(r))) throw Error('manifest and standard reports disagree');
}
export async function reconcile(entries, {load, publish, strict, today, log = console.log}) {
  const errors = [];
  for (const entry of entries) {
    try {
      if (!entry.reports) {
        if (strict || entry.date !== today) throw Error('not listed in upstream manifest');
        log(entry.date + ': pending upstream manifest'); continue;
      }
      const edition = load(entry.date);
      verifyManifest(entry, edition);
      await publish(edition);
      log(entry.date + ': reconciled');
    } catch (error) {
      errors.push(entry.date + ': ' + error.message);
      log(errors.at(-1));
    }
  }
  if (errors.length) throw Error(errors.join('; '));
}
async function main() {
  const env = process.env;
  const commit = env.UPSTREAM_COMMIT;
  if (!/^[a-f0-9]{40}$/.test(commit ?? '')) throw Error('fixed upstream commit required');
  const git = (...args) => execFileSync('git', args, {encoding:'utf8', maxBuffer:16 << 20, stdio:['ignore','pipe','pipe']});
  const manifest = JSON.parse(git('show', commit + ':manifest.json'));
  const sequence = Number(git('show', '-s', '--format=%ct', commit).trim());
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw Error('invalid sequence');
  const today = shanghaiDate();
  const explicit = env.EDITION_DATE || '';
  const apply = process.argv.includes('--apply');
  await reconcile(plan(manifest, today, explicit), {
    today, strict: !!explicit || env.EVENT_NAME !== 'schedule' || env.TRIGGER_SCHEDULE === '0 10 * * *',
    load: date => ({...loadUpstreamEdition({checkout:'.', commit, date}), sequence}),
    publish: async edition => {
      const batches = makeBatches(edition);
      if (apply) await publishBatches(batches, {baseURL:env.DAILY_RADAR_API_URL, token:env.DAILY_RADAR_ADMIN_API_KEY});
    },
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(e => { console.error(e.message); process.exitCode = 1; });
