!macro customHeader
  !define /redef MUI_BGCOLOR "1B1029"
  !define /redef MUI_TEXTCOLOR "F4ECFF"
!macroend

!macro customWelcomePage
  !define /redef MUI_WELCOMEPAGE_TITLE "安装魔盒聚口"
  !define /redef MUI_WELCOMEPAGE_TEXT "欢迎使用魔盒聚口安装向导。$\r$\n$\r$\n接下来会把桌面工具箱安装到此电脑，并创建开始菜单和桌面快捷方式。"
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro customUnWelcomePage
  !define /redef MUI_WELCOMEPAGE_TITLE "卸载魔盒聚口"
  !define /redef MUI_WELCOMEPAGE_TEXT "此向导将从电脑中移除魔盒聚口。$\r$\n$\r$\n卸载程序只移除应用安装文件，用户数据不会被静默删除。"
  !insertmacro MUI_UNPAGE_WELCOME
!macroend
