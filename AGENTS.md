# For every agent that changes this website

This repository is public. Never write a secret, an email address or a private name into it.

1. Never push to main. A push there is live within minutes, and the owner's next publish undoes it, because the true copy of the site is on the owner's computer. Work on a branch of your own.
2. Leave alone what tools make: `search-index.json`, `site-map/site-map.html`, `stats/data.json`, and in each page the blocks between "begin" and "end" comments, such as `site-menu` and `default.css`. The block `article.css` is the exception: a page's own changes go there.
3. The words on the pages are the owner's. Propose a change of a sentence before you make it. Use no em-dash.
4. Test your branch before you hand it over. The tests are in the public repository pundirp/artificialminds-app: read `Tests/site/README.md` there, under "Before a publish". A new page or interactive needs no new test, because the test finds it.
5. Push the branch, and give the owner its name and the test's answer.
