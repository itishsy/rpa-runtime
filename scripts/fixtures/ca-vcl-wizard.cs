// Harmless native control fixture. No driver files, registry changes or reboot APIs.
using System;
using System.Runtime.InteropServices;
public static class CaVclWizard {
    delegate IntPtr Proc(IntPtr h,uint m,IntPtr w,IntPtr l);
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct WClass { public uint style;public IntPtr proc;public int clsExtra,wndExtra;public IntPtr instance,icon,cursor,background;public IntPtr menu,name; }
    [StructLayout(LayoutKind.Sequential)] struct Msg { public IntPtr h;public uint message;public UIntPtr w;public IntPtr l;public uint time;public int x,y;public uint extra; }
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetClassInfo(IntPtr instance,string name,out WClass cls);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern ushort RegisterClass(ref WClass cls);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateWindowEx(uint ex,string cls,string title,uint style,int x,int y,int width,int height,IntPtr parent,IntPtr id,IntPtr instance,IntPtr param);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr DefWindowProc(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll")] static extern void PostQuitMessage(int code);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetMessage(out Msg msg,IntPtr h,uint min,uint max);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref Msg msg);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr DispatchMessage(ref Msg msg);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    static Proc handler=Handle;
    static IntPtr root,now,later,agree,restart;
    static int page;
    static System.Collections.Generic.List<IntPtr> controls=new System.Collections.Generic.List<IntPtr>();
    static IntPtr Add(string cls,string label,int id,uint style,int y) {
        IntPtr h=CreateWindowEx(0,cls,label,0x50000000|style,20,y,430,28,root,new IntPtr(id),IntPtr.Zero,IntPtr.Zero);if(h==IntPtr.Zero)throw new Exception("Create control failed");controls.Add(h);return h;
    }
    static void Page() {
        foreach(IntPtr h in controls)DestroyWindow(h);controls.Clear();
        if(page==0) {Add("TNewStaticText","欢迎使用 深圳CA数字证书驱动 安装向导",0,0,20);Add("TNewButton","下一步(N) >",1,1,110);}
        if(page==1) {Add("TNewStaticText","许可协议",0,0,20);agree=Add("TNewRadioButton","我接受许可协议(A)",2,9,60);Add("TNewButton","下一步(N) >",1,1,110);}
        if(page==2) {
            Add("TNewStaticText","需要重新启动计算机，现在要重启吗？",0,0,20);
            now=Add("TNewRadioButton","是，现在重新启动",3,9,60);SendMessage(now,0xF1,new IntPtr(1),IntPtr.Zero);
            later=Add("TNewRadioButton","否，我稍后再自行重新启动",4,9,100);Add("TNewButton","完成(F)",1,1,150);
        }
        if(page==3) {Add("TNewStaticText","安装完成",0,0,20);restart=Add("TNewCheckBox","安装完成后重启计算机",5,3,60);SendMessage(restart,0xF1,new IntPtr(1),IntPtr.Zero);Add("TNewButton","完成(F)",1,1,110);}
    }
    static bool Checked(IntPtr h){return SendMessage(h,0xF0,IntPtr.Zero,IntPtr.Zero)!=IntPtr.Zero;}
    static IntPtr Handle(IntPtr h,uint m,IntPtr w,IntPtr l) {
        if(m==0x111 && l!=IntPtr.Zero) {
            int id=(int)(w.ToInt64()&65535);
            if(id==4){SendMessage(now,0xF1,IntPtr.Zero,IntPtr.Zero);SendMessage(later,0xF1,new IntPtr(1),IntPtr.Zero);}
            if(id==1) {
                if(page==1&&!Checked(agree))throw new Exception("License was not selected");
                if(page==2&&(Checked(now)||!Checked(later)))throw new Exception("Restart was not deferred");
                if(page==3){if(Checked(restart))throw new Exception("Restart checkbox stayed selected");DestroyWindow(root);}
                else {page++;Page();}
            }
            return IntPtr.Zero;
        }
        if(m==2){PostQuitMessage(page==3?0:2);return IntPtr.Zero;}
        return DefWindowProc(h,m,w,l);
    }
    public static void Main() {
        foreach(string name in new string[]{"TNewButton","TNewRadioButton","TNewCheckBox","TNewStaticText"}) {
            WClass cls;if(!GetClassInfo(IntPtr.Zero,name=="TNewStaticText"?"Static":"Button",out cls))throw new Exception("GetClassInfo failed");cls.name=Marshal.StringToHGlobalUni(name);cls.instance=IntPtr.Zero;if(RegisterClass(ref cls)==0)throw new Exception("RegisterClass failed");
        }
        WClass form=new WClass();form.name=Marshal.StringToHGlobalUni("TWizardForm");form.proc=Marshal.GetFunctionPointerForDelegate(handler);if(RegisterClass(ref form)==0)throw new Exception("Register form failed");
        root=CreateWindowEx(0,"TWizardForm","RPA CA VCL Test",0x10CF0000,120,120,500,270,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);Page();
        Msg msg;int status;while((status=GetMessage(out msg,IntPtr.Zero,0,0))>0){TranslateMessage(ref msg);DispatchMessage(ref msg);}Environment.Exit((int)msg.w.ToUInt64());
    }
}
