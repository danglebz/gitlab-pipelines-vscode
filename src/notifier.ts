import * as vscode from 'vscode';
import type { Account } from './accounts.ts';
import { errorMessage, mapLimit, type GitLabClient, type GlPipeline, type GlProject } from './gitlab.ts';
import type { Config } from './config.ts';
import type { JobLogProvider } from './jobLog.ts';
import { accountHref } from './mrPage.ts';
import { neutralizeLinks, prettyRef } from './util.ts';

export interface FinishedPipeline {
  project: GlProject;
  pipeline: GlPipeline;
}

const OPEN_WEB = 'Open in GitLab';
const OPEN_LOG = 'Show Log';

export class Notifier {
  constructor(private readonly logs: JobLogProvider) {}

  async pipelinesFinished(acc: Account, client: GitLabClient, items: FinishedPipeline[], cfg: Config): Promise<void> {
    let list = items.filter(
      (i) => i.pipeline.status === 'failed' || (cfg.notifications === 'all' && i.pipeline.status === 'success'),
    );
    if (!list.length) return;

    // The pipelines list API has no author; look it up only for the few that just finished.
    if (cfg.notifyOnlyMine && !cfg.onlyMine) {
      const owners = await mapLimit(list, 4, async (i) => {
        try {
          return (await client.getPipeline(i.project.id, i.pipeline.id)).user?.id;
        } catch {
          return undefined;
        }
      });
      list = list.filter((_, idx) => owners[idx] === acc.userId);
      if (!list.length) return;
    }

    if (list.length > 3) {
      const failed = list.filter((i) => i.pipeline.status === 'failed').length;
      const pick = await vscode.window.showWarningMessage(
        neutralizeLinks(`[${acc.label}] ${list.length} pipelines finished — ${failed} failed`),
        'Open Pipelines View',
      );
      if (pick) void vscode.commands.executeCommand('workbench.view.extension.gitlabPipelines');
      return;
    }
    await Promise.all(list.map((i) => this.show(acc, client, i)));
  }

  private async show(acc: Account, client: GitLabClient, { project, pipeline }: FinishedPipeline): Promise<void> {
    const what = `[${acc.label}] ${project.path_with_namespace} #${pipeline.iid} (${prettyRef(pipeline.ref)})`;
    // Opens only a link on the account's own origin (the one its token goes to): a `web_url` from a hostile server or proxy never leaves it.
    const openWeb = () => {
      const href = accountHref(pipeline.web_url, acc.baseUrl);
      if (!href) {
        void vscode.window.showErrorMessage(neutralizeLinks(`Could not open the link: it is not on ${new URL(acc.baseUrl).host}`));
        return;
      }
      void vscode.env.openExternal(vscode.Uri.parse(href));
    };

    if (pipeline.status !== 'failed') {
      if ((await vscode.window.showInformationMessage(neutralizeLinks(`✅ Pipeline passed — ${what}`), OPEN_WEB)) === OPEN_WEB) openWeb();
      return;
    }

    const pick = await vscode.window.showErrorMessage(neutralizeLinks(`❌ Pipeline failed — ${what}`), OPEN_LOG, OPEN_WEB);
    if (pick === OPEN_WEB) openWeb();
    if (pick !== OPEN_LOG) return;
    try {
      const failed = await client.listPipelineJobs(project.id, pipeline.id, ['failed']);
      const job = failed.find((j) => !j.allow_failure) ?? failed[0];
      if (job) await this.logs.open(acc.id, project.id, job.id, job.name);
      else openWeb();
    } catch (e) {
      void vscode.window.showErrorMessage(neutralizeLinks(`Could not open the log: ${errorMessage(e)}`));
    }
  }
}
