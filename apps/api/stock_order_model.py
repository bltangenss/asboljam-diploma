"""Optional evidence that a posted receipt belongs to one approved supplier order."""
from sqlalchemy import CheckConstraint, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


class StockReceiptOrder(Base):
    __tablename__ = 'stock_receipt_orders'
    movement_id: Mapped[str] = mapped_column(String(64), ForeignKey('stock_movements.id'), primary_key=True)
    plan_id: Mapped[str] = mapped_column(String(64), ForeignKey('plans.id'))
    plan_version: Mapped[int] = mapped_column(Integer)
    supplier_id: Mapped[str] = mapped_column(String(64))
    supplier_name: Mapped[str] = mapped_column(String(128))
    target_date: Mapped[str] = mapped_column(String(10))
    order_fingerprint: Mapped[str] = mapped_column(String(64))
    __table_args__ = (CheckConstraint('plan_version >= 1', name='ck_stock_receipt_order_version'),
                      Index('ix_stock_receipt_order_scope', 'plan_id', 'plan_version', 'supplier_id'))

    def descriptor(self):
        return {name: getattr(self, name) for name in ('plan_id','plan_version','supplier_id','supplier_name','target_date')}
