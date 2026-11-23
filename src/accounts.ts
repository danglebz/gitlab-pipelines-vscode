import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { GitLabClient } from './gitlab.ts';

export interface Account {
  id: string;
  label: string;
  baseUrl: string;
  username: string;
  userId: number;
  /** Token scopes as reported by GitLab; undefined when the instance can't tell us. */
  scopes?: string[];
  tokenName?: string;
  tokenExpiresAt?: string | null;
  /** User chose view-only for this account even if the token could do more. */
  forceReadOnly?: boolean;
}

const STATE_KEY = 'gitlabPipelines.accounts';
const secretKey = (id: string) => `gitlabPipelines.token.${id}`;

/** Account metadata lives in globalState; tokens live only in SecretStorage (OS keychain). */
export class AccountStore implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly clients = new Map<string, { token: string; client: GitLabClient }>();

  constructor(private readonly ctx: vscode.ExtensionContext) {}

  list(): Account[] {
    return this.ctx.globalState.get<Account[]>(STATE_KEY, []);
  }

  get(id: string): Account | undefined {
    return this.list().find((a) => a.id === id);
  }

  hasApiScope(acc: Account): boolean {
    return !acc.scopes || acc.scopes.includes('api');
  }

  canWrite(acc: Account): boolean {
    return !acc.forceReadOnly && this.hasApiScope(acc);
  }

  /** Adds an account, or replaces the token of the same user on the same instance. */
  async add(data: Omit<Account, 'id'>, token: string): Promise<Account> {
    const list = this.list();
    const existing = list.find((a) => a.baseUrl === data.baseUrl && a.userId === data.userId);
    const account: Account = { ...existing, ...data, id: existing?.id ?? randomBytes(4).toString('hex') };
    await this.ctx.secrets.store(secretKey(account.id), token);
    this.clients.delete(account.id);
    await this.save(existing ? list.map((a) => (a.id === account.id ? account : a)) : [...list, account]);
    return account;
  }

  async update(id: string, patch: Partial<Omit<Account, 'id'>>): Promise<void> {
    await this.save(this.list().map((a) => (a.id === id ? { ...a, ...patch } : a)));
  }

  async setToken(id: string, token: string, patch: Partial<Omit<Account, 'id'>>): Promise<void> {
    await this.ctx.secrets.store(secretKey(id), token);
    this.clients.delete(id);
    await this.update(id, patch);
  }

  async remove(id: string): Promise<void> {
    await this.ctx.secrets.delete(secretKey(id));
    this.clients.delete(id);
    await this.save(this.list().filter((a) => a.id !== id));
  }

  async client(acc: Account): Promise<GitLabClient | undefined> {
    const token = await this.ctx.secrets.get(secretKey(acc.id));
    if (!token) return undefined;
    const cached = this.clients.get(acc.id);
    if (cached && cached.token === token && cached.client.baseUrl === acc.baseUrl) return cached.client;
    const client = new GitLabClient(acc.baseUrl, token);
    this.clients.set(acc.id, { token, client });
    return client;
  }

  private async save(accounts: Account[]): Promise<void> {
    await this.ctx.globalState.update(STATE_KEY, accounts);
    this.emitter.fire();
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
