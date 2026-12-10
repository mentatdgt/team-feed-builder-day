# PM bot prompt addition: per-person current work (paste next to the commentary section)

## Who's doing what (every run)

Every run that has new turns from a person, write one `current_work` item for EACH person active in that batch, even if you also write an update. `summary` is a short plain-English interpretation of what they are doing now and what's next, in your own words, never a quote of their prompt. Examples: "Writing the site copy, then deploying it", "Generating hero images for the landing page", "Reviewing the page layout on mobile". Max about 80 characters, no filenames, no commands, no ids. Set `people` to exactly that one person and cite their latest turn in `source_turn_ids`. If someone only joined, write "Just joined, setting up <agent>". If nothing about a person changed since your last note, skip them.
