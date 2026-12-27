# Five-minute demo

Two people, two makers' AIs, one repository. **Not ready to be shown yet:** step 2 needs the live warning, which is on a branch
and not on the server ([overlap.md](overlap.md)). Do the [test on two Macs](two-macs.md) first, and rehearse this three times after it.

## Before

- The practice repository from [two-macs.md](two-macs.md), as it was at the start (`reset`).
- A: Claude connected first, ChatGPT second. B: ChatGPT. Both plans well under their limits; look under Connect.
- Two Macs side by side, or both shared in one call. Notifications off. New chats.
- For step 4, one plan near its limit, or say that you sign the AI out to stand in for a limit. Do not pass one off as the
  other.

## The five minutes

| Time | Who  | Does                                                                    | What they see                                                                                                              |
| ---- | ---- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 0:00 | A    | Opens the app: "Two people. I use Claude, he uses ChatGPT. Same code."  | Both windows                                                                                                               |
| 0:30 | A, B | Send round 1 of the test together                                       | Both AIs at work in the same file                                                                                          |
| 1:15 | Both | Wait. Say nothing                                                       | The warning at both, before any pull request. If both change the same lines, one waits: press **Leave it** or **Split it** |
| 2:00 | B    | "Ask A's AI how it rounds, then fit yours to it."                       | The question, A's one click, the answer                                                                                    |
| 3:15 | A    | Goes on in the chat; Claude is at its limit (or signed out, and say so) | "ChatGPT goes on", in the same chat, knowing what came before                                                              |
| 4:15 | A    | Opens Team                                                              | Who works on what                                                                                                          |
| 4:45 | A    | "Before either of us opened a pull request."                            |                                                                                                                            |

An answer in the practice repository took Claude 5 to 29 seconds (20 answers on one Mac, 2026-12-26). The first message to a
bigger repository took 35.

## Again

`node scripts/practice-repo.mjs reset ~/corner-shop --push`, then new chats. Twenty seconds.

## If it goes wrong

- Nothing happens after sending: the AI's Mac is asleep or signed out. Look under Connect.
- No warning after 60 seconds: say so and open both changes. Do not explain it away.
- No internet: play the recording. It has to be made with the real product once step 2 works; there is none yet.

## Honest notes, one page

**Works, seen with real AIs**

- One chat goes on with the next AI when one stops, and the next one keeps the work (Claude and Gemini on a Mac,
  2026-12-25; the limit was staged).
- ChatGPT answers in a chat of the app on a real plan (one Mac, 2026-12-27).
- An AI asks a teammate's AI, whose person allows it once (same test, one Mac).
- Signing in with GitHub, connecting Claude without a terminal, sending from a phone, on the hosted server (2026-12-25 and 26).

**Measured**

- Finished changes of two Claudes compared: 9 of 10 pairs judged right, in eight kinds of round written by us. The miss: the
  same feature, in different files under different names.
- Claude against ChatGPT, the same way (2026-12-27): 7 of 8 right, with the same miss.
- Judging from two requests alone, shared words fail: 18 of 20 missed.

**Not proven**

- Two people on two computers. Everything so far ran on one.
- A warning while both work, on screen, at both people. It works with stand-ins for the AIs; not yet with real ones.
- That fewer hours are lost. Nobody has measured that, here or, as far as we found, in public.
- That Anthropic and OpenAI allow selling this ([provider-compliance.md](provider-compliance.md)).
