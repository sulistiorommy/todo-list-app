// Middleware: Redirect ke login jika user belum login
function requireAuth(req, res, next) {
    if (req.session && req.session.userId) {
        return next();
    }
    // For API/AJAX requests, return JSON instead of redirect
    if (req.xhr || (req.headers.accept && req.headers.accept.includes('application/json')) || req.path.startsWith('/api/')) {
        return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
    res.redirect('/login');
}

module.exports = requireAuth;
