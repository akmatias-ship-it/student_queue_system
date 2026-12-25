const multer = require('multer');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024, files: 1 },
  fileFilter(req, file, done) {
    if (!/\.csv$/i.test(file.originalname)) return done(new Error('Upload a .csv file.'));
    done(null, true);
  },
});

module.exports = (req, res, next) => {
  if (req.method !== 'POST') return next();
  upload.single('csv')(req, res, (error) => {
    if (error) {
      req.flash('error', error.message || 'The CSV upload could not be processed.');
      return res.redirect('/admin/users/import');
    }
    next();
  });
};
