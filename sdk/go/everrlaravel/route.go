package everrlaravel

import "go.laravel.com/web"

// RouteHeader sets the x-everr-route response header to the matched route's
// pattern, such as /orders/{order}, the value Laravel records as the server
// span's http.route. @everr/otel-web names a browser request span after it,
// so the browser and server spans of one request share a name.
//
// Add it to the web and API middleware stacks, which run after the route
// has matched:
//
//	Middleware: func(m *laravel.Middleware, cfg *config.Config) {
//		m.Web.Append(everrlaravel.RouteHeader{})
//		m.API.Append(everrlaravel.RouteHeader{})
//	},
type RouteHeader struct{}

// Handle sets the header on the response, when a route matched.
func (RouteHeader) Handle(r *web.Request, next web.Next) *web.Response {
	res := next(r)
	if route := r.Route().URI; route != "" && res != nil {
		res.Header.Set("x-everr-route", route)
	}

	return res
}
