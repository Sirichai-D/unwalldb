// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { findTableName, tablesInSql } from '../../src/shared/sql/table-refs';

describe('tablesInSql', () => {
  it('finds FROM, JOIN, UPDATE, INTO and ALTER TABLE across statements, once each', () => {
    const sql = `SELECT * FROM orders o JOIN customers c ON c.id = o.customer_id;
      UPDATE stock SET n = 1; INSERT INTO audit (id) VALUES (1);
      ALTER TABLE IF EXISTS products ADD x int; SELECT * FROM orders;`;
    expect(tablesInSql(sql, 'postgres').sort()).toEqual(['audit', 'customers', 'orders', 'products', 'stock']);
  });

  it('reads quoted and qualified names and comma lists', () => {
    expect(tablesInSql('SELECT * FROM "sales"."orders", `b`', 'mysql')).toEqual(['sales.orders', 'b']);
    expect(tablesInSql('ALTER TABLE ONLY public.t ADD c int', 'postgres')).toEqual(['public.t']);
  });

  it('reads a quoted name after ALTER TABLE', () => {
    expect(tablesInSql('ALTER TABLE `orders` ADD x int', 'mysql')).toEqual(['orders']);
    expect(tablesInSql('ALTER TABLE IF EXISTS ONLY "sales"."orders" ADD x int', 'postgres')).toEqual(['sales.orders']);
  });

  it('ignores names inside strings and comments', () => {
    expect(tablesInSql("SELECT 'from secret' FROM a -- join hidden\n/* alter table z */", 'sqlite')).toEqual(['a']);
  });
});

describe('findTableName', () => {
  it('matches without the schema', () => {
    expect(findTableName('orders', ['sales.orders'])).toBe('sales.orders');
    expect(findTableName('missing', ['a'])).toBeUndefined();
  });
});
