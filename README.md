# McMillan Pocket Money

Private family app: each child's balance at a glance, weekly pocket money added automatically, spends logged from either parent's phone.

## Deploy (Netlify)
1. Netlify > Add new site > Import from GitHub > pick this repo. Build settings come from `netlify.toml` (no build command needed).
2. Site configuration > Environment variables > add `FAMILY_KEY` = the PIN you'll both type on your phones.
3. Deploy, open the site on each phone, enter the PIN, then Share > Add to Home Screen.

## How it works
- Data lives in Netlify Blobs (store `pocket-money`). Every request needs the family PIN.
- Each child has a pocket money schedule (future changes like birthday rises can be set ahead) and an optional loan; repayments and any balloon are taken automatically on payday.
- Kids can be given their own PIN in Admin: they see only their own balance, history and loan, and can't change anything.
- Photos are uploaded from inside the app (Settings for the family photo; open a child > Edit for theirs).

## Run locally
`npm install` then `npm run local` (PIN from `.env`, default `change-me`).
