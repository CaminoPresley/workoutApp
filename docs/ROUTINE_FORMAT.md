# Writing a workout routine file

You are writing one Markdown file that a workout app will read. The app is strict: anything missing or misspelled is rejected, with the line where the problem is. Follow this page exactly.

This routine is for two people: **Person 1** and **Person 2**.

## What to do

1. Ask the user for anything you need and don't know, such as goals, days per week, equipment and current weights. Don't invent a person's working weights without saying so.
2. Write the routine to a file such as `routine.md`, using the format below.
3. Check it with `node verifier.ts routine.md`. It needs Node 22.18 or newer and nothing else. If Node complains about modules, rename the file to `verifier.mts` and run that.
4. Fix every problem it lists, then run it again until it prints `OK`.
5. Give the user the finished file. They upload it to the app.

If you can't run code, go through the checklist at the end by hand. The app runs the same checks on upload and gives the user a list of problems to send back to you.

## Complete example

```md
<!-- workout-format: 1 -->
# Routine: Push Pull Legs
> Note: Rest 2 minutes between sets.

## Week 1
> Note: Go light this week.

### Day: Push
> Note: Warm up your shoulders first.

#### Exercise: Bench Press
> Note: Pause at the bottom.
> Set 2 note: Stop one rep before failure.

| Set | Person | Amount | Load | Note |
|---|---|---|---|---|
| 1 | Person 1 | 8 reps | 135 lb | |
| 1 | Person 2 | 8 reps | 95 lb | Use a spotter |
| 2 | Person 1 | 6-8 reps | 145 lb | |
| 2 | Person 2 | 6-8 reps | 100 lb | |

#### Exercise: Plank

| Set | Person | Amount | Load |
|---|---|---|---|
| 1 | Person 1 | 1.5 min | none |
| 1 | Person 2 | 45 sec | none |

### Day: Legs

#### Exercise: Leg Extension

| Set | Person | Amount | Load |
|---|---|---|---|
| 1 | Person 1 | 12 reps | notch 7 |
| 1 | Person 2 | 12 reps | notch 5 |
| 2 | Person 1 | 12 reps | notch 7 |
| 2 | Person 2 | skip | none |
```

## Structure

The first line must be `<!-- workout-format: 1 -->`. After it, use only these headings, in this order of nesting:

| Level | Heading | Rules |
|---|---|---|
| Routine | `# Routine: Name` | Exactly one per file |
| Week | `## Week 1` | Count up from 1. Only the number, no title. A one-week routine may leave it out |
| Day | `### Day: Name` | At least one per week |
| Exercise | `#### Exercise: Name` | At least one per day |

Write out every week in full. There is no way to say "same as week 1".

## The sets table

Every exercise needs one table. Its columns are `Set`, `Person`, `Amount` and `Load`, in that order. You may add a fifth column, `Note`.

- Sets count up from 1 with none missing. The verifier doesn't mind the order of the rows, but list them in order.
- Every set needs one row for Person 1 and one row for Person 2.
- Never leave `Amount` or `Load` empty.

**Amount** is one of these:

| Write | Meaning |
|---|---|
| `8 reps` | Repetitions, whole numbers from 1 to 999 |
| `8-12 reps` | A range, low to high. Works for minutes and seconds too |
| `1.5 min` | Minutes, above 0 and up to 600 |
| `45 sec` | Seconds, above 0 and up to 3600 |
| `skip` | This person doesn't do this set. The load must be `none` |

**Load** is one of these:

| Write | Meaning |
|---|---|
| `135 lb` | Weight in pounds, above 0 and up to 2000 |
| `notch 7` | The pin or notch on a machine, from 0 to 100 |
| `4 in` | Inches of extension, from 0 to 100 |
| `none` | No load, such as bodyweight. Never write `0 lb` |

Numbers can have up to two decimals, except reps. Convert kilograms to pounds. For dumbbells, say in a note whether the weight is per hand.

## Notes

Notes are optional and can go at any level.

- **Routine, week, day or exercise:** put `> Note: text` under its heading. Use several `> Note:` lines for a longer note.
- **One set, both people:** put `> Set 2 note: text` under the exercise heading.
- **One set, one person:** use the `Note` column. Write `\|` if you need a bar character.

## Not allowed

- Any other text, heading, list, link or image. Put extra information in a note.
- A code fence around the file.
- Hidden or control characters.

## Limits

| What | Most |
|---|---|
| File size | 512 KB. A file just under this with very long notes can still be too large to save, and the verifier says so |
| Weeks | 52 |
| Days in a week | 14 |
| Exercises in a day | 40 |
| Sets in an exercise | 30 |
| Sets in the whole file | 4000 |
| Name | 80 characters |
| Note | 1000 characters |

## Checklist

- The first line is the format line.
- Weeks and sets count up from 1 with none missing.
- Every set has a row for Person 1 and a row for Person 2.
- Every `Amount` and `Load` is filled in and has its unit.
- Every line is a heading, a note or part of a table.
