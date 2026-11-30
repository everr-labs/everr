---
"@everr/app": patch
---

The dashboards list, the runbooks list, the rule picker of the Silence dialog, the built-in dashboards that need data, and the Service, Environment and attribute filters in Explore now show the last values they loaded right away, instead of waiting for a request. This holds after a page reload and in a new tab. Each list updates when the latest values arrive. When you change the time range, the Explore filters keep the previous list until the new one loads. The values are kept in your browser for each user and organization, for up to 7 days, and are removed when you log out.
