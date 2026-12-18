export function createCategoryRepository(db) {
  const listStatement = db.prepare(
    "SELECT categories.id AS id," +
      " categories.name AS name," +
      " COUNT(themes.id) AS count" +
      " FROM categories" +
      " LEFT JOIN themes ON themes.category_id = categories.id" +
      " GROUP BY categories.id" +
      " ORDER BY categories.position",
  );

  const countStatement = db.prepare("SELECT COUNT(*) AS count FROM categories");
  const themeCountStatement = db.prepare(
    "SELECT COUNT(*) AS count FROM themes WHERE category_id = ?",
  );
  const findStatement = db.prepare(
    "SELECT id, name, position FROM categories WHERE id = ?",
  );
  const nextPositionStatement = db.prepare(
    "SELECT COALESCE(MAX(position), 0) + 1 AS next FROM categories",
  );
  const insertStatement = db.prepare(
    "INSERT INTO categories (name, position) VALUES (?, ?)",
  );
  const renameStatement = db.prepare(
    "UPDATE categories SET name = ? WHERE id = ?",
  );
  const deleteStatement = db.prepare("DELETE FROM categories WHERE id = ?");

  function list() {
    return listStatement.all();
  }

  function count() {
    return countStatement.get().count;
  }

  function themeCount(id) {
    const numeric = Number(id);
    if (!Number.isInteger(numeric)) return 0;
    return themeCountStatement.get(numeric).count;
  }

  function findById(id) {
    const numeric = Number(id);
    if (!Number.isInteger(numeric)) return undefined;
    return findStatement.get(numeric);
  }

  const create = db.transaction((name) => {
    const { next } = nextPositionStatement.get();
    return Number(insertStatement.run(name, next).lastInsertRowid);
  });

  function rename(id, name) {
    renameStatement.run(name, Number(id));
  }

  function remove(id) {
    deleteStatement.run(Number(id));
  }

  return { list, count, themeCount, findById, create, rename, remove };
}
