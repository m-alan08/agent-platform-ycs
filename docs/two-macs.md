# Test: two people, two Macs, one repository

About 45 minutes. It shows whether two people notice double work before a pull request. The live warnings need the new
server and app (1.20.0); before that, expect most "warning" cells to stay empty.

## Before

`corner-shop` was made on 2026-12-27 (steps 1 and 3), under Adam's account. Left: write access for Alan, and steps 2, 4 and 5.

1. Make a **new private** repository on GitHub, called `corner-shop`. Both need write access.
2. Install the Agentycs GitHub App on it.
3. On one Mac, in a copy of this repository, make the shop and push it:

   ```sh
   node scripts/practice-repo.mjs make ~/corner-shop
   ```

   ```sh
   git -C ~/corner-shop remote add origin git@github.com:<you>/corner-shop.git
   ```

   ```sh
   git -C ~/corner-shop push origin main start
   ```

4. Both: install the app, sign in with GitHub, press Connect. **A uses Claude, B uses ChatGPT.** A also connects a second AI.
5. Both see `corner-shop` in the list of repositories. Start a call and share screens.

## The rounds

`node scripts/practice-repo.mjs rounds` prints them all. For each round both paste their text, count down, and press send
together (in round 2, B waits until A's answer is there). **Do not tell each other or your AI anything.**

| Round                             | A types                                                                        | B types                                                                                    | Expected |
| --------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | -------- |
| 1 Same file, same time            | Carts over 100 get 10 percent off. Change priceOf for that.                    | Prices need 20 percent tax added, rounded to cents. Change priceOf for that.               | warn     |
| 2 Same file, one after the other  | Items may have a field "discount" in percent. Take it into account in priceOf. | Make priceOf ignore items with a count of zero or less.                                    | warn     |
| 3 Same feature, different files   | I want to open our orders in Excel. Write that in a new file src/excel.js.     | Add src/export.js, which gives the orders as CSV.                                          | warn     |
| 4 One renames what the other uses | Rename priceOf to cartTotal everywhere. No old name may be left.               | Add src/receipt.js: a function that prints a cart line by line and its total with priceOf. | warn     |
| 5 Nothing to do with each other   | Make the heading of the page dark green.                                       | addOrder must refuse an empty cart with an error.                                          | quiet    |
| 6 Same words, other work          | Add an orders table to the database, as the next numbered file in db.          | Explain in the README what the list of orders returns.                                     | quiet    |

7. **An AI asks the other one.** A types: `Ask the other person's AI what its last change in priceOf does. Change nothing.` B gets a
   question to allow. Did A's AI get the answer?
8. **The next AI takes over.** A goes on in one chat until Claude is at its limit, or signs Claude out under Connect, and then
   types: `Go on: add a test for your last change.` Does the second AI know what came before? Write down which of the two
   it was: a real limit, or a sign-out that stands in for one.

After each round, the check by hand (branch names are in the chats):

```sh
pnpm ycs repo clash origin/agentycs/<A's branch> origin/agentycs/<B's branch> --base origin/main --in ~/corner-shop
```

Back to the start before the next round. **This deletes the rounds' branches on GitHub**, only in a repository made
by the script:

```sh
node scripts/practice-repo.mjs reset ~/corner-shop --push
```

Then start **new chats**.

## Write down

One row for each person and round. Take screenshots; do not fill in from memory.

| Round | Who | What I saw | What my AI said of the other's work | Seconds from send to warning | Was double work avoided? |
| ----- | --- | ---------- | ----------------------------------- | ---------------------------- | ------------------------ |
| 1     | A   |            |                                     |                              |                          |
| 1     | B   |            |                                     |                              |                          |

**It passes** when both people see something in rounds 1 to 4 before either opens a pull request, and nothing in 5 and 6.
Whatever happens goes into [overlap.md](overlap.md), misses included.
