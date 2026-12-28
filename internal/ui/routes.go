package ui

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	log "github.com/sirupsen/logrus"
)

// rootFiles the static files served beside /assets: the favicon and what a
// browser reads to put the UI on a home screen (no auth: it asks without cookies)
var rootFiles = []struct{ path, contentType string }{
	{"/favicon.ico", ""},
	{"/robots.txt", ""},
	{"/manifest.webmanifest", "application/manifest+json"},
	{"/apple-touch-icon.png", ""},
	{"/icon-192.png", ""},
	{"/icon-512.png", ""},
	{"/icon-maskable-512.png", ""},
}

// indexCacheControl how a browser keeps index.html: asked again on every open. Firefox shows its copy and
// asks behind it instead; there it does what sw.js does elsewhere, because Firefox on a phone takes long
// to start a service worker (homelab docs/decisions/2026-12-25-timeline-slow-link.md).
func indexCacheControl(userAgent string) string {
	if strings.Contains(userAgent, "Firefox/") {
		return "private, max-age=0, stale-while-revalidate=2592000"
	}
	return "no-cache"
}

// RegisterRoutes the apps routes
func (app *ReactAppWrapper) RegisterRoutes(router *gin.Engine) {
	// the build names each file by its content: a browser that has one never asks again
	assets := router.Group(app.prefix, func(c *gin.Context) {
		if f, err := app.Open(strings.TrimPrefix(c.Request.URL.Path, app.prefix)); err == nil {
			f.Close()
			c.Header("Cache-Control", "public, max-age=31536000, immutable")
		}
	})
	assets.StaticFS("/", app)
	router.GET("/sw.js", func(c *gin.Context) {
		c.Header("Content-Type", "text/javascript")
		c.Header("Cache-Control", "no-cache")
		c.FileFromFS("/sw.js", app.fs)
	})

	for _, f := range rootFiles {
		router.GET(f.path, func(c *gin.Context) {
			// the image has no mime.types file: name the type Go does not know
			if f.contentType != "" {
				c.Header("Content-Type", f.contentType)
			}
			c.FileFromFS(f.path, app.fs)
		})
	}
	// the OpenAPI description of every route; no auth (it holds no data)
	router.GET("/openapi.json", serveOpenAPI)
	// the tablet's "#" pane: what each rule tag does, for AUTOMATION_API_USER;
	// no auth (tailnet only; it holds tag and folder names, no documents)
	router.GET("/tag-help", app.tagHelp)

	//hack for index.html
	router.NoRoute(func(c *gin.Context) {
		uri := c.Request.RequestURI
		log.Info(uri)
		if strings.HasPrefix(uri, "/api") ||
			strings.HasPrefix(uri, "/ui/api") ||
			// a file of an older build: index.html in its place would be kept as that file
			strings.HasPrefix(uri, app.prefix+"/") ||
			c.Request.Method != http.MethodGet {

			c.AbortWithStatus(http.StatusNotFound)
			return
		}

		c.Header("Cache-Control", indexCacheControl(c.Request.UserAgent()))
		c.Header("Vary", "User-Agent")
		c.FileFromFS(indexReplacement, app)
	})

	r := router.Group("/ui/api")
	r.POST("register", app.register)
	r.POST("login", app.login)
	// Error reporting config for the browser. No auth: errors on the login page
	// count too, and a DSN only grants sending events.
	r.GET("glitchtip", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"dsn": app.cfg.GlitchtipBrowserDSN, "release": app.cfg.Version})
	})
	r.GET("logout", func(c *gin.Context) {
		c.SetCookie(cookieName, "/", -1, "", "", false, true)
		c.Status(http.StatusOK)
	})
	//with authentication
	auth := r.Group("")
	auth.Use(app.authMiddleware())
	auth.HEAD("/", func(c *gin.Context) {
		c.Status(http.StatusOK)
	})
	auth.GET("sync", func(c *gin.Context) {
		uid := userID(c)
		br := c.GetString(browserIDContextKey)
		log.Info("browser", br)
		app.h.NotifySync(uid, br)
	})

	auth.GET("newcode", app.newCode)

	// passcode (PIN) reset approval
	auth.GET("passcode/resets", app.listPasscodeResets)
	auth.POST("passcode/resets/:uuid/approve", app.approvePasscodeReset)
	auth.DELETE("passcode/resets/:uuid", app.dismissPasscodeReset)

	// auth.GET("profile", app.newCode)
	auth.POST("profile", app.changePassword)
	// auth.POST("changeEmail", app.changePassword)

	auth.GET("documents/:docid/metadata", app.getDocumentMetadata)

	// the documents API: the web login or the AUTOMATION_API_TOKEN (agents);
	// with the token, DELETE moves to the Trash instead of removing
	docs := r.Group("")
	docs.Use(app.automationAuth())
	app.registerDocumentRoutes(docs)

	// integrations
	auth.GET("integrations", app.listIntegrations)
	auth.POST("integrations", app.createIntegration)
	auth.GET("integrations/:intid", app.getIntegration)
	auth.PUT("integrations/:intid", app.updateIntegration)
	auth.DELETE("integrations/:intid", app.deleteIntegration)

	auth.GET("integrations/:intid/explore/*path", app.exploreIntegration)
	auth.GET("integrations/:intid/metadata/*path", app.getMetadataIntegration)
	auth.GET("integrations/:intid/download/*path", app.downloadThroughIntegration)

	app.registerAutomationRoutes(r, auth)

	ss := auth.Group("screenshare")
	ss.GET("room", app.screenshareJoinActive)
	ss.GET("room/:roomId", app.screenshareGetRoom)
	ss.GET("offer", app.screenshareGetOffer)
	ss.POST("room/:roomId/answer", app.screenshareSendAnswer)
	ss.DELETE("room/:roomId", app.screenshareDeleteRoom)

	//admin
	admin := auth.Group("")
	admin.Use(app.adminMiddleware())
	admin.GET("users/:userid", app.getUser)
	admin.DELETE("users/:userid", app.deleteUser)
	admin.PUT("users", app.updateUser)
	admin.POST("users", app.createUser)
	admin.GET("users", app.getAppUsers)
}
