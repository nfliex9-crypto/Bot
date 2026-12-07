#property strict
#property script_show_inputs

input string ExpectedAccountLast4 = "";

void OnStart()
{
   const string server = AccountInfoString(ACCOUNT_SERVER);
   const string login = IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN));
   const int length = StringLen(login);
   if(server != "MetaQuotes-Demo" ||
      AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO ||
      !TerminalInfoInteger(TERMINAL_CONNECTED) || length < 4 ||
      StringLen(ExpectedAccountLast4) != 4 ||
      StringSubstr(login, length - 4) != ExpectedAccountLast4)
   {
      Print("Incorrect or disconnected MetaQuotes Demo account.");
      return;
   }

   const datetime capturedUtc = TimeGMT();
   const datetime capturedServer = TimeTradeServer();
   const double equity = AccountInfoDouble(ACCOUNT_EQUITY);
   const double balance = AccountInfoDouble(ACCOUNT_BALANCE);
   const string fileName = "sentinel-metaquotes-demo-evidence.csv";
   const int handle = FileOpen(fileName, FILE_WRITE | FILE_CSV | FILE_ANSI, ',');
   if(handle == INVALID_HANDLE)
   {
      Print("Unable to write the local evidence file.");
      return;
   }

   FileWrite(handle, "record", "server", "account_last4", "market",
             "value_1", "value_2", "value_3", "value_4", "value_5");
   FileWrite(handle, "account_snapshot", server, ExpectedAccountLast4, "",
             (long)capturedUtc, (long)capturedServer, AccountInfoString(ACCOUNT_CURRENCY),
             DoubleToString(balance, 2), DoubleToString(equity, 2));

   string markets[2] = {"XAUUSD", "EURUSD"};
   for(int market = 0; market < ArraySize(markets); ++market)
   {
      const string symbol = markets[market];
      MqlTick tick;
      if(SymbolInfoTick(symbol, tick) && tick.bid > 0 && tick.ask > tick.bid)
      {
         FileWrite(handle, "terminal_tick", server, ExpectedAccountLast4, symbol,
                   tick.time_msc, DoubleToString(tick.bid, 8), DoubleToString(tick.ask, 8), "", "");
      }

      for(int day = 0; day < 7; ++day)
      {
         for(uint session = 0; session < 32; ++session)
         {
            datetime opens, closes;
            if(!SymbolInfoSessionTrade(symbol, (ENUM_DAY_OF_WEEK)day, session, opens, closes))
               break;
            FileWrite(handle, "weekly_trade_session", server, ExpectedAccountLast4, symbol,
                      day, session, (long)opens, (long)closes, "");
         }
      }
   }

   FileClose(handle);
   Print("Read-only evidence saved in MQL5/Files/", fileName);
}
