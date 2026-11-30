---
"@everr/app": patch
---

The dashboards list, the runbooks list, the rule picker of the Silence dialog, and the Service, Environment and attribute filters in Explore now show the last values they loaded right away, instead of waiting for a request. This holds after a page reload and in a new tab. The Explore filters also do it after you change the time range. The built-in dashboards also show which ones need data right away. Each list updates when the latest values arrive. The values are kept in your browser for each user and organization, for up to 7 days, and are removed when you log out.
