namespace CaGdca {
    using System;
    using System.Drawing;
    using System.Drawing.Imaging;
    using System.Runtime.InteropServices;

    public static class Wizard {
        [StructLayout(LayoutKind.Sequential)] struct Point {
            public int X, Y;
            public Point(int x, int y) { X = x; Y = y; }
        }
        [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] struct MouseInput {
            public int X, Y;
            public uint Data, Flags, Time;
            public IntPtr ExtraInfo;
        }
        [StructLayout(LayoutKind.Sequential)] struct Input {
            public uint Type;
            public MouseInput Mouse;
        }
        [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
        [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flag);
        [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
        [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] input, int size);

        static bool IsActive(IntPtr window) {
            return window != IntPtr.Zero && CaNoReboot.ClassName(window) == "TWizardForm" &&
                GetForegroundWindow() == window && CaNoReboot.Owns(window) && CaNoReboot.Enabled(window);
        }

        // Each template stores its size followed by opaque sample points (x, y, RGB).
        public static int[] Match(Bitmap frame, int[][] templates) {
            var region = new Rectangle(0, 0, frame.Width, frame.Height);
            var data = frame.LockBits(region, ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
            try {
                var pixels = new int[frame.Width * frame.Height];
                for (int y = 0; y < frame.Height; y++)
                    Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), pixels, y * frame.Width, frame.Width);
                var matches = new int[templates.Length];
                for (int i = 0; i < templates.Length; i++) {
                    var t = templates[i];
                    int found = -1;
                    for (int y = 0; y <= frame.Height - t[1]; y++) {
                        for (int x = 0; x <= frame.Width - t[0]; x++) {
                            int j = 2;
                            while (j < t.Length && (pixels[(y + t[j + 1]) * frame.Width + x + t[j]] & 0xFFFFFF) == t[j + 2])
                                j += 3;
                            if (j != t.Length) continue;
                            int center = (y + t[1] / 2) * frame.Width + x + t[0] / 2;
                            found = found < 0 ? center : -2;
                            if (found == -2) break;
                        }
                        if (found == -2) break;
                    }
                    matches[i] = found;
                }
                return matches;
            } finally { frame.UnlockBits(data); }
        }

        static int[] Scan(IntPtr window, int[][] templates, out Point origin) {
            origin = new Point(0, 0);
            Rect rect;
            if (!IsActive(window) || !GetClientRect(window, out rect) ||
                rect.Right != 650 || (rect.Bottom != 450 && rect.Bottom != 508) ||
                !ClientToScreen(window, ref origin)) return null;
            using (var frame = new Bitmap(rect.Right, rect.Bottom, PixelFormat.Format32bppRgb))
            using (var graphics = Graphics.FromImage(frame)) {
                try { graphics.CopyFromScreen(origin.X, origin.Y, 0, 0, frame.Size); }
                catch (System.ComponentModel.Win32Exception) { return null; }
                return Match(frame, templates);
            }
        }

        public static int[] Scan(IntPtr window, int[][] templates) {
            Point origin;
            return Scan(window, templates, out origin);
        }

        public static bool Click(IntPtr window, int[] template, int location) {
            Point origin;
            int[] check = Scan(window, new[] { template }, out origin);
            if (check == null || location < 0 || check[0] != location || !IsActive(window)) return false;
            var point = new Point(origin.X + location % 650, origin.Y + location / 650);
            IntPtr target = WindowFromPoint(point);
            Rect button;
            if (target == IntPtr.Zero || GetAncestor(target, 3) != window ||
                CaNoReboot.WindowProcessId(target) != CaNoReboot.WindowProcessId(window) ||
                !CaNoReboot.Enabled(target) || !GetWindowRect(target, out button) ||
                button.Right - button.Left != template[0] || button.Bottom - button.Top != template[1]) return false;
            string cls = CaNoReboot.ClassName(target);
            if (!cls.Equals("gdipButton", StringComparison.OrdinalIgnoreCase) &&
                !cls.Equals("Button", StringComparison.OrdinalIgnoreCase)) return false;
            Point previous;
            if (GetAsyncKeyState(1) < 0 || !GetCursorPos(out previous) || !SetCursorPos(point.X, point.Y)) return false;
            try {
                if (!IsActive(window) || WindowFromPoint(point) != target) return false;
                var input = new[] {
                    new Input { Mouse = new MouseInput { Flags = 0x0002 } },
                    new Input { Mouse = new MouseInput { Flags = 0x0004 } }
                };
                return SendInput((uint)input.Length, input, Marshal.SizeOf(typeof(Input))) == input.Length;
            } finally {
                System.Threading.Thread.Sleep(100);
                Point current;
                if (GetCursorPos(out current) && current.X == point.X && current.Y == point.Y)
                    SetCursorPos(previous.X, previous.Y);
            }
        }
    }
}
