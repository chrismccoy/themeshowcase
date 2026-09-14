export function createDashboardController({ themes, categories }) {
  return {
    show(req, res) {
      res.locals.active = "dashboard";
      res.render("admin/dashboard", {
        title: "Dashboard",
        themeCount: themes.count(),
        categoryCount: categories.count(),
      });
    },
  };
}
