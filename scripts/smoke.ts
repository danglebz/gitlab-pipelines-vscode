// Read-only smoke test of the API client + log formatter against a real GitLab.
//   GITLAB_URL=https://gitlab.example.com GITLAB_TOKEN=glpat-… pnpm smoke
// Only GET requests are made.
import { GitLabClient, mapLimit } from '../src/gitlab.ts';
import { formatTrace } from '../src/logFormat.ts';

const url = process.env.GITLAB_URL;
const token = process.env.GITLAB_TOKEN;
if (!url || !token) {
  console.error('set GITLAB_URL and GITLAB_TOKEN');
  process.exit(2);
}

const c = new GitLabClient(url, token);
const user = await c.getUser();
const tokenInfo = await c.getTokenInfo();
console.log(`user @${user.username} · token can write: ${tokenInfo ? tokenInfo.scopes.includes('api') : 'unknown'}`);

const projects = await c.listProjects(10);
const withPipelines = (
  await mapLimit(projects, 5, async (p) => ({ p, pipelines: await c.listPipelines(p.id, { perPage: 3 }).catch(() => []) }))
).filter((x) => x.pipelines.length);
console.log(`projects ${projects.length}, with pipelines ${withPipelines.length}`);
for (const { p, pipelines } of withPipelines) {
  console.log(`  ${p.path_with_namespace}: ${pipelines.map((x) => `#${x.iid} ${x.ref} ${x.status}`).join(' | ')}`);
}

const first = withPipelines[0];
if (first) {
  const pipeline = first.pipelines[0];
  const jobs = await c.listPipelineJobs(first.p.id, pipeline.id);
  console.log(`jobs of ${first.p.path_with_namespace} #${pipeline.iid}: ${jobs.map((j) => `${j.stage}/${j.name}=${j.status}`).join(', ')}`);

  const pool = (await Promise.all(first.pipelines.map((pl) => c.listPipelineJobs(first.p.id, pl.id)))).flat();
  const done = pool.find((j) => j.status === 'success' || j.status === 'failed');
  if (done) {
    const raw = await c.getTrace(first.p.id, done.id);
    const { lines, sections } = formatTrace(raw);
    console.log(`trace of job ${done.name} #${done.id}: ${raw.length} bytes → ${lines.length} lines, ${sections.length} sections`);
    for (const s of sections) {
      console.log(`  ${'  '.repeat(s.depth)}${s.title} [${s.startLine}-${s.endLine}] ${s.durationSec ?? '?'}s`);
    }
    const leftovers = lines.filter((l) => /\x1b|section_(start|end):|^\d{4}-\d{2}-\d{2}T\S+Z [0-9a-f]{2}[OE]/.test(l));
    console.log(`lines still containing ANSI / markers / timestamps: ${leftovers.length}`);
  }
}
