import datetime as dt,lzma,struct,unittest
from public_forex_data import decode
class Tests(unittest.TestCase):
 def test_valid(self):
  raw=lzma.compress(struct.pack(">IIIIIf",0,110000,110010,109990,110020,3.0))
  rows=decode(raw,"EURUSD",dt.date(2026,12,2))
  self.assertEqual(len(rows),1)
  self.assertEqual(rows[0]["close"],1.1001)
 def test_ohlc_rejected(self):
  with self.assertRaises(ValueError): decode(lzma.compress(struct.pack(">IIIIIf",0,110000,110010,110020,110030,3.0)),"EURUSD",dt.date(2026,12,2))
 def test_crypto_rejected(self):
  with self.assertRaises(ValueError): decode(b"","BTCUSD",dt.date(2026,12,2))
 def test_bad_time(self):
  with self.assertRaises(ValueError): decode(lzma.compress(struct.pack(">IIIIIf",1,110000,110010,109990,110020,3.0)),"EURUSD",dt.date(2026,12,2))
if __name__=="__main__":unittest.main()
