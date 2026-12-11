# Demo script

About three minutes. Record it on the deployed link, so the video shows the real setup.

## Before recording

- Open the app a minute early. The free API host can take that long to wake up.
- Check the free limits in AI Studio. If a daily limit is used up, the recording will show an error. Record on a day with quota left.
- Use a fresh account.
- Prepare `lease.pdf`, a two-page file with a sentence such as "Rent is due on the first day of each month."
- Prepare a second copy of `lease.pdf` with the rent day changed to the 5th. Upload it under the same file name.

## Script

| Time | On screen | What to say |
|---|---|---|
| 0:00 | The login page | "This app answers questions from your own documents. Every answer cites its source. When the documents do not answer, it says so." |
| 0:15 | Sign up, then upload `lease.pdf` | "The file is checked by type and size. The text is split into passages, and each passage gets a vector for search." |
| 0:40 | The document list, with the version, the summary and the suggested questions | "The app writes a short summary and three questions when a file is uploaded." Click one of the questions. |
| 1:00 | The answer with its `[1]` chip. Open the chip. | "The answer cites a passage. The chip shows the document, its version, the page and the text." |
| 1:30 | Ask a question the document does not cover | "The document does not answer this, so the app says so instead of guessing." |
| 1:50 | Upload the second copy of `lease.pdf`. Ask the rent question again. | The notice reads "Replaced lease.pdf: v1 → v2." "The answer now uses the new version." |
| 2:15 | Delete the document, then show the empty list | "Delete removes the document and its vectors. Later answers cannot use it." |
| 2:30 | The chat, or the README | "I chose refusal over guessing, with a citation on every answer. A wrong answer in a real decision costs more than no answer, and the reader can check each citation." |
| 2:50 | The README's risks section | "The price: some correct answers are refused when the words and the meaning do not match closely enough. The threshold was tuned on only two documents, and the README says so. The free limits and the data use are listed there too." |

## Points to defend if asked

- Why refusal over a best guess: a confident wrong answer about a lease or a contract can cost real money. A refusal costs one more question.
- Why citations are required: every claim can be checked against the passage it came from. An answer with no valid citation is turned into a refusal.
- Why hybrid search: vectors miss exact codes and names, and keyword search misses paraphrases. Using both covers each other's gaps.
- What is not built: OCR, table structure, saved history, sharing and streaming. The README says why.
