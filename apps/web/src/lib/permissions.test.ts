import { describe, expect, it } from 'vitest';
import { ROLES, can, canAssignRole, type Action } from './permissions';

const strict = { approvalRequired: true, editorsMayApprove: false };
const loose = { approvalRequired: false, editorsMayApprove: true };

describe('can', () => {
  it('denies everything without a role', () => {
    expect(can(null, 'workspace.read')).toBe(false);
    expect(can(undefined, 'post.draft', loose)).toBe(false);
  });

  it('gives client viewers no direct access', () => {
    const actions: Action[] = ['workspace.read', 'post.draft', 'post.approve', 'members.read', 'media.upload'];
    for (const a of actions) expect(can('client_viewer', a, loose)).toBe(false);
  });

  it('keeps holds, policies and billing with the owner only', () => {
    for (const r of ROLES) {
      const expected = r === 'owner';
      expect(can(r, 'holds.edit', loose)).toBe(expected);
      expect(can(r, 'policy.edit', loose)).toBe(expected);
      expect(can(r, 'billing.manage', loose)).toBe(expected);
    }
  });

  it('limits irreversible actions to owner and admin', () => {
    for (const r of ROLES) {
      const expected = r === 'owner' || r === 'admin';
      expect(can(r, 'account.disconnect', loose)).toBe(expected);
      expect(can(r, 'post.delete_published', loose)).toBe(expected);
    }
  });

  it('lets editors approve or schedule only when the workspace allows it', () => {
    expect(can('editor', 'post.approve', strict)).toBe(false);
    expect(can('editor', 'post.approve', loose)).toBe(true);
    expect(can('editor', 'post.schedule_without_approval', strict)).toBe(false);
    expect(can('editor', 'post.schedule_without_approval', loose)).toBe(true);
    expect(can('editor', 'post.approve')).toBe(false);
  });

  it('never lets viewers or approvers draft', () => {
    expect(can('viewer', 'post.draft', loose)).toBe(false);
    expect(can('approver', 'post.draft', loose)).toBe(false);
  });
});

describe('canAssignRole', () => {
  it('lets only owners grant owner or admin', () => {
    expect(canAssignRole('owner', 'owner')).toBe(true);
    expect(canAssignRole('admin', 'admin')).toBe(false);
    expect(canAssignRole('admin', 'owner')).toBe(false);
    expect(canAssignRole('admin', 'editor')).toBe(true);
    expect(canAssignRole('editor', 'viewer')).toBe(false);
  });
});
