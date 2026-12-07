# Branch work

> **If you are a subagent:** never commit, push, switch branches, merge, stash or reset. Leave your changes in the working tree. The main session handles git.

The user works from an iPad and can't easily see branches. So two things matter most: work is never left only inside a session, and the user is always told where it is. If the project's `CLAUDE.md` sets its own git rules, those win over this file. A session that only reads code or answers questions needs none of this.

In the commands below, write the owner and repository names out. Read them from `git remote get-url origin`.

## Before the first change

1. Check where you are: `git status -sb`, and which branch is the default one (`gh api repos/OWNER/REPO --jq .default_branch`, or `git remote show origin`).
2. Look for work that was left behind: open pull requests (`gh api "repos/OWNER/REPO/pulls?state=open"`) and branches that are ahead of the default branch. If you find any, tell the user in one line and ask whether to merge it, continue it or leave it, before you start something new.
3. Work on a task branch, never directly on the default branch: merging there usually deploys the app. A cloud session normally starts on its own `claude/...` branch, so use that. Otherwise create `claude/<short-task-name>` from the up-to-date default branch.
4. If the default branch is empty (a new repository), no pull request can be opened against it. Ask the user, then put a first commit on the default branch (a README, or the kit) and branch from there.

One task, one branch. An unrelated new request gets a new branch from the default branch, after the current work is committed and pushed.

## While working

- Commit and push often: at every working checkpoint and after each agent finishes, even when the checks don't pass yet (start that message with "WIP"). Unpushed work is lost when a cloud session ends or a usage limit cuts it off.
- Say what changed and why in each commit message.
- Never force-push, rewrite pushed history or delete a branch unless the user asks.
- Keep changes to the kit (`.claude/`) in their own pull request, apart from app changes.

## Finishing

1. The checks pass (`test-runner`), and the work is committed and pushed.
2. Open a pull request into the default branch. In a cloud session use the REST API, because `gh pr` does not work there: `gh api repos/OWNER/REPO/pulls -f title=... -f head=<branch> -f base=<default> -f body=...`. If you can't open one, ask the user to tap **Create PR**.
3. In the pull request and in your reply, say in plain words what changed, how it was checked, and what merging will start (a deploy, an app build), if the project has one.
4. Merge only when the user says so: `gh api -X PUT repos/OWNER/REPO/pulls/NUMBER/merge -f merge_method=merge`, once GitHub reports the pull request as mergeable. Then check that the build or deploy the merge started has passed, and report the result.
5. If that deploy fails, or the user says the live app is broken after a merge, first offer to undo the merge with a revert pull request (`git revert -m 1 <merge commit>` on a new branch). Look for the cause once the live app works again.

## Always say where the work is

End every task that changed files with one line like this:

`Where: branch claude/brand-filter · pushed · pull request #12 open · not in main yet. Say "merge" to make it live.`

## When branches drift

- Your branch is behind the default branch: merge the default branch into it (don't rebase pushed work), then run the checks again.
- Merge conflicts: resolve them yourself, since they need judgment. Run the checks and tell the user which files conflicted.
- Two sessions on one repository: separate branches. If both touch the same files, finish and merge one first.
